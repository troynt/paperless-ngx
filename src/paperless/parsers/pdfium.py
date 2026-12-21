"""PDFium operations shared by ingestion and the isolated page renderer."""

from __future__ import annotations

import math
import sys
from contextlib import closing
from typing import TYPE_CHECKING

import pypdfium2 as pdfium
from PIL import Image

if TYPE_CHECKING:
    from pathlib import Path


def page_size(page: pdfium.PdfPage) -> tuple[float, float]:
    # PDFium silently falls back to MediaBox for an empty CropBox.
    left, bottom, right, top = page.get_cropbox()
    if right <= left or top <= bottom:
        raise ValueError("Empty PDF CropBox")
    size = page.get_size()
    if not all(math.isfinite(x) and x > 0 for x in size):
        raise ValueError("Invalid PDF page dimensions")
    return size


def render_page(
    page: pdfium.PdfPage,
    dpi: float,
    *,
    grayscale: bool = False,
) -> Image.Image:
    if not math.isfinite(dpi) or dpi <= 0:
        raise ValueError("Invalid rendering resolution")
    width, height = page_size(page)
    scale = dpi / 72
    pixels = math.ceil(width * scale) * math.ceil(height * scale)
    if Image.MAX_IMAGE_PIXELS and pixels > 2 * Image.MAX_IMAGE_PIXELS:
        raise Image.DecompressionBombError(f"PDF page would render {pixels} pixels")
    with closing(
        page.render(scale=scale, draw_annots=True, grayscale=grayscale),
    ) as bitmap:
        # Detach the pixels before releasing the native bitmap.
        return bitmap.to_pil().convert("L" if grayscale else "RGB")


def _ordered_lines(text: pdfium.PdfTextPage, content: str) -> str:
    # OCRmyPDF can prepend an OCR layer above the native content stream.
    # Only use character offsets when they map exactly to the bounded text.
    if (
        "\n" not in content
        or len(content) != text.count_chars()
        or content != text.get_text_range()
    ):
        return content
    lines = []
    offset = 0
    for line in content.splitlines(keepends=True):
        if line.strip():
            _, bottom, _, _ = text.get_charbox(offset)
            lines.append((bottom, line.rstrip("\r\n")))
        offset += len(line)
    lines.sort(key=lambda item: item[0], reverse=True)
    return "\n".join(line for _, line in lines)


def extract_text(path: Path, *, redo: bool = False) -> str:
    # PDFium is process-global and not thread-safe, even across documents.
    from ocrmypdf.builtin_plugins.pypdfium import _pdfium_lock

    pages = []
    with _pdfium_lock, pdfium.PdfDocument(path) as document:
        for page in document:
            with closing(page), closing(page.get_textpage()) as text:
                content = text.get_text_bounded()
                if redo and not page.get_rotation():
                    content = _ordered_lines(text, content)
                pages.append(content.replace("\r\n", "\n"))
    return "\n".join(pages)


if __name__ == "__main__":
    # Template previews and zone OCR need a hard timeout on native rendering.
    source, target, number, resolution, limit = sys.argv[1:]
    Image.MAX_IMAGE_PIXELS = int(limit) or None
    with pdfium.PdfDocument(source) as document:
        document.init_forms()
        if not 1 <= int(number) <= len(document):
            raise ValueError("Page out of range")
        image = render_page(
            document[int(number) - 1],
            float(resolution),
            grayscale=target.endswith(".pgm"),
        )
        image.save(target, quality=90)
