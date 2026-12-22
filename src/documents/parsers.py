from __future__ import annotations

import logging
import mimetypes
import shutil
import subprocess
import sys
from enum import Enum
from pathlib import Path
from typing import Final

from PIL import Image

from documents.utils import copy_file_with_basic_stats
from documents.utils import run_subprocess
from paperless.parsers import pdfium
from paperless.parsers.registry import get_parser_registry

logger = logging.getLogger("paperless.parsing")


def is_mime_type_supported(mime_type: str) -> bool:
    """
    Returns True if the mime type is supported, False otherwise
    """
    return get_parser_registry().get_parser_for_file(mime_type, "") is not None


def get_default_file_extension(mime_type: str) -> str:
    """
    Returns the default file extension for a mimetype, or
    an empty string if it could not be determined
    """
    parser_class = get_parser_registry().get_parser_for_file(mime_type, "")
    if parser_class is not None:
        supported = parser_class.supported_mime_types()
        if mime_type in supported:
            return supported[mime_type]

    ext = mimetypes.guess_extension(mime_type)
    return ext if ext else ""


def get_supported_file_extensions() -> set[str]:
    extensions = set()
    for parser_class in get_parser_registry().all_parsers():
        for mime_type, ext in parser_class.supported_mime_types().items():
            extensions.update(mimetypes.guess_all_extensions(mime_type))
            # Python's stdlib might be behind, so also add what the parser
            # says is the default extension
            # This makes image/webp supported on Python < 3.11
            extensions.add(ext)

    return extensions


def get_default_thumbnail() -> Path:
    """
    Returns the path to a generic thumbnail
    """
    return (Path(__file__).parent / "resources" / "document.webp").resolve()


_THUMBNAIL_MAX_WIDTH: Final[int] = 500
_THUMBNAIL_MAX_HEIGHT: Final[int] = 5000
# Applied before supersampling, so tiny pages are not enlarged
_THUMBNAIL_MAX_DPI: Final[int] = 300
# Rendering at a multiple and downsampling keeps text crisper
_THUMBNAIL_SUPERSAMPLE: Final[int] = 2


class PageImageFormat(Enum):
    PNG = ".png"
    JPEG = ".jpg"
    PGM = ".pgm"


def rasterize_pdf_page(
    in_path: Path,
    out_stem: Path,
    *,
    dpi: float,
    image_format: PageImageFormat = PageImageFormat.PNG,
    page: int = 1,
    timeout: float | None = None,
    logging_group=None,
) -> Path:
    """
    Rasterize one page in a separate process so native work can be timed out.

    Args:
        in_path: The PDF to render.
        out_stem: Where to write the image, without a suffix.
        dpi: Resolution, which may be fractional.
        image_format: The image format to write, PNG by default.
        page: The 1-based page number to render, the first page by default.
        timeout: Seconds to allow the renderer to run, no limit by default.
        logging_group: Group attached to the debug log record.

    Returns:
        The one file written, out_stem plus the format's suffix.

    Raises:
        ParseError: The renderer failed or timed out.
    """
    output = out_stem.with_name(out_stem.name + image_format.value)
    args = [
        sys.executable,
        "-I",
        pdfium.__file__,
        str(in_path),
        str(output),
        str(page),
        str(dpi),
        str(Image.MAX_IMAGE_PIXELS or 0),
    ]

    logger.debug("Execute: " + " ".join(args), extra={"group": logging_group})

    try:
        run_subprocess(args, logger=logger, timeout=timeout)
    except (subprocess.CalledProcessError, OSError) as e:
        raise ParseError(f"Unable to render PDF page {page}") from e
    except subprocess.TimeoutExpired as e:
        raise ParseError(f"PDF rendering timed out after {timeout}s") from e
    return output


def encode_thumbnail_webp(
    png_path: Path,
    out_path: Path,
    *,
    supersample: int = 1,
) -> None:
    """
    Flattens alpha onto white, undoes supersampling, shrinks to fit and saves as WebP.
    """
    try:
        with Image.open(png_path) as im:
            if im.mode in ("RGBA", "LA"):
                flattened = Image.new("RGB", im.size, (255, 255, 255))
                flattened.paste(im, mask=im.split()[-1])
            else:
                flattened = im.convert("RGB")

        _save_thumbnail(flattened, out_path, supersample)
    except (OSError, Image.DecompressionBombError) as e:
        raise ParseError(f"Unable to encode thumbnail from {png_path}") from e


def _save_thumbnail(image: Image.Image, out_path: Path, supersample: int) -> None:
    # Undo supersampling and clamp to the bounds in a single resize.
    scale = min(
        1 / supersample,
        _THUMBNAIL_MAX_WIDTH / image.width,
        _THUMBNAIL_MAX_HEIGHT / image.height,
    )
    if scale < 1:
        image = image.resize(
            (
                max(1, round(image.width * scale)),
                max(1, round(image.height * scale)),
            ),
            Image.Resampling.LANCZOS,
        )
    image.save(out_path, format="WEBP")


def _thumbnail_dpi(width_pts: float, height_pts: float) -> float:
    return min(
        _THUMBNAIL_MAX_DPI,
        _THUMBNAIL_MAX_WIDTH * 72 / width_pts,
        _THUMBNAIL_MAX_HEIGHT * 72 / height_pts,
    )


def _render_pdfium_thumbnail(in_path: Path, out_path: Path) -> None:
    import pypdfium2
    from ocrmypdf.builtin_plugins.pypdfium import _pdfium_lock

    try:
        with _pdfium_lock, pypdfium2.PdfDocument(in_path) as pdf:
            pdf.init_forms()
            if not len(pdf):
                raise ParseError("PDF has no pages")
            page = pdf[0]
            dpi = _thumbnail_dpi(*pdfium.page_size(page))
            image = pdfium.render_page(page, dpi * _THUMBNAIL_SUPERSAMPLE)
        _save_thumbnail(image, out_path, _THUMBNAIL_SUPERSAMPLE)
    except (
        pypdfium2.PdfiumError,
        OSError,
        ValueError,
        Image.DecompressionBombError,
    ) as e:
        raise ParseError(f"PDFium thumbnail failed: {e}") from e


def _repair_pdf_with_qpdf(in_path: Path, out_path: Path) -> None:
    # qpdf exits 3 after a repair; --warning-exit-0 keeps that from failing
    try:
        shutil.copy(in_path, out_path)
        run_subprocess(
            ["qpdf", "--warning-exit-0", "--replace-input", str(out_path)],
            logger=logger,
        )
    except (subprocess.CalledProcessError, OSError) as e:
        raise ParseError(f"qpdf repair failed for {in_path}") from e


def make_thumbnail_from_pdf_qpdf_fallback(
    in_path: Path,
    temp_dir: Path,
    logging_group=None,
) -> Path:
    out_path = temp_dir / "convert_qpdf.webp"
    repaired_path = temp_dir / "repaired.pdf"

    logger.warning(
        "Thumbnail generation failed, attempting qpdf repair and retry.",
        extra={"group": logging_group},
    )

    try:
        _repair_pdf_with_qpdf(in_path, repaired_path)
        _render_pdfium_thumbnail(repaired_path, out_path)
        return out_path

    except ParseError as e:
        logger.error(f"Unable to make thumbnail after qpdf repair: {e}")
        # The caller might expect a generated thumbnail that can be moved,
        # so we need to copy it before it gets moved.
        # https://github.com/paperless-ngx/paperless-ngx/issues/3631
        default_thumbnail_path = temp_dir / "document.webp"
        copy_file_with_basic_stats(get_default_thumbnail(), default_thumbnail_path)
        return default_thumbnail_path


def make_thumbnail_from_pdf(in_path: Path, temp_dir: Path, logging_group=None) -> Path:
    """Render the first page in memory, retrying on a repaired copy."""
    out_path = temp_dir / "convert.webp"
    try:
        _render_pdfium_thumbnail(in_path, out_path)
        return out_path
    except ParseError as e:
        logger.warning("Unable to make PDF thumbnail: %s", e)
        return make_thumbnail_from_pdf_qpdf_fallback(
            in_path,
            temp_dir,
            logging_group,
        )


class ParseError(Exception):
    pass
