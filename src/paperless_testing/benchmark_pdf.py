"""Measure PDFium without OCR or indexing, optionally against legacy Poppler."""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter

import pypdfium2 as pdfium
from PIL import Image
from PIL import ImageChops
from PIL import ImageStat
from rapidfuzz.distance import Levenshtein

from documents.parsers import _render_pdfium_thumbnail
from documents.parsers import _thumbnail_dpi
from documents.parsers import encode_thumbnail_webp
from paperless.parsers.pdfium import extract_text


def _poppler_text(path: Path) -> str:
    with TemporaryDirectory() as tmp:
        out = Path(tmp) / "text.txt"
        subprocess.run(
            ["pdftotext", "-q", "-layout", "-enc", "UTF-8", path, out],
            check=True,
            capture_output=True,
        )
        return out.read_text(encoding="utf-8")


def _poppler_thumbnail(path: Path, output: Path) -> None:
    info = subprocess.check_output(
        ["pdfinfo", "-f", "1", "-l", "1", path],
        text=True,
        env={**os.environ, "LC_ALL": "C"},
    )
    size = re.search(r"Page\s+1 size:\s+([\d.]+) x ([\d.]+)", info)
    if not size:
        raise ValueError(f"Cannot determine page size: {path.name}")
    width, height = map(float, size.groups())
    if re.search(r"Page\s+1 rot:\s+(90|270)\b", info):
        width, height = height, width
    stem = output.with_suffix("")
    subprocess.run(
        [
            "pdftoppm",
            "-f",
            "1",
            "-l",
            "1",
            "-r",
            str(2 * _thumbnail_dpi(width, height)),
            "-png",
            "-singlefile",
            "-cropbox",
            path,
            stem,
        ],
        check=True,
        capture_output=True,
    )
    encode_thumbnail_webp(stem.with_suffix(".png"), output, supersample=2)


_BIDI_CONTROLS = str.maketrans(
    "",
    "",
    "\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069",
)


def _normalize(text: str) -> str:
    # Fold ligatures and ignore directional controls, but never reorder text.
    text = unicodedata.normalize("NFKC", text).translate(_BIDI_CONTROLS)
    return " ".join(text.split())


def _rate(errors: int, total: int) -> str:
    return f"{errors / total:.2%}" if total else "n/a"


@dataclass
class _Quality:
    literal_matches: int = 0
    normalized_matches: int = 0
    char_errors: int = 0
    chars: int = 0
    word_errors: int = 0
    words: int = 0

    def record(self, reference: str, actual: str) -> str:
        literal = reference.split() == actual.split()
        self.literal_matches += literal
        expected = _normalize(reference)
        observed = _normalize(actual)
        self.normalized_matches += expected == observed
        chars = Levenshtein.distance(expected, observed)
        words = Levenshtein.distance(expected.split(), observed.split())
        self.char_errors += chars
        self.chars += len(expected)
        self.word_errors += words
        self.words += len(expected.split())
        if not chars:
            return "match" if literal else "normalized match"
        return f"{chars} character edits, {words} word edits"


def _quality(references: dict[Path, str], *, compare: bool) -> None:
    engines = {"PDFium": extract_text}
    if compare:
        engines["Poppler"] = _poppler_text
    scores = {name: _Quality() for name in engines}
    for path, reference in references.items():
        results = []
        for name, extract in engines.items():
            result = scores[name].record(reference, extract(path))
            results.append(f"{name}: {result}")
        sys.stdout.write(f"{path.name}: {'; '.join(results)}\n")
    count = len(references)
    for name, score in scores.items():
        sys.stdout.write(
            f"{name}: literal {score.literal_matches}/{count}, "
            f"normalized {score.normalized_matches}/{count}, "
            f"CER {_rate(score.char_errors, score.chars)}, "
            f"WER {_rate(score.word_errors, score.words)}\n",
        )


def _compare(
    stage: str,
    paths: list[Path],
    runs: int,
    poppler: Callable[[Path], object] | None,
    pdfium: Callable[[Path], object],
) -> None:
    timings: tuple[list[float], list[float]] = ([], [])
    for run in range(runs):
        for index in (run % 2, 1 - run % 2):
            process = (poppler, pdfium)[index]
            if process is None:
                continue
            start = perf_counter()
            for path in paths:
                process(path)
            timings[index].append((perf_counter() - start) * 1000)
    new = median(timings[1])
    result = f"{stage}: PDFium {new:.1f} ms"
    if timings[0]:
        old = median(timings[0])
        result += f", Poppler {old:.1f} ms ({old / new:.2f}x)"
    sys.stdout.write(result + "\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdfs", nargs="*", type=Path, help="Override bundled samples")
    parser.add_argument("--compare-poppler", action="store_true")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--runs", type=int, default=7)
    mode.add_argument(
        "--quality",
        action="store_true",
        help="Score embedded text against bundled references or PDF.txt sidecars",
    )
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    samples = Path(__file__).resolve().parents[1] / "paperless" / "tests" / "samples"
    paths = [path.absolute() for path in args.pdfs] or sorted(
        path for path in samples.glob("*/*.pdf") if path.name != "encrypted.pdf"
    )
    if not paths or not all(path.is_file() for path in paths):
        parser.error("Expected readable PDF files")

    if args.compare_poppler:
        tools = ["pdftotext"] if args.quality else ["pdftotext", "pdfinfo", "pdftoppm"]
        for tool in tools:
            if not shutil.which(tool):
                parser.error(f"--compare-poppler requires {tool}")
        version = subprocess.run(
            ["pdftotext", "-v"],
            check=True,
            capture_output=True,
            text=True,
        ).stderr.splitlines()[0]
        sys.stdout.write(f"{version}; ")
    sys.stdout.write(f"pypdfium2 {pdfium.PYPDFIUM_INFO}\n")
    if args.quality:
        try:
            if args.pdfs:
                references = {
                    path: path.with_name(path.name + ".txt").read_text(
                        encoding="utf-8-sig",
                    )
                    for path in paths
                }
            else:
                bundled = json.loads(
                    (samples / "pdf_text.json").read_text(encoding="utf-8"),
                )
                references = {
                    path: bundled[path.relative_to(samples).as_posix()]
                    for path in paths
                }
        except (OSError, KeyError, ValueError) as e:
            parser.error(f"Cannot load PDF reference text: {e}")
        _quality(references, compare=args.compare_poppler)
        return
    sys.stdout.write(f"{len(paths)} PDFs, median batch time over {args.runs} runs\n")
    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        # Keep cross-filesystem I/O (e.g. WSL host mounts) out of the timings.
        inputs = [
            shutil.copyfile(path, work / f"input-{i}.pdf")
            for i, path in enumerate(paths)
        ]
        old = work / "poppler.webp"
        new = work / "pdfium.webp"

        def poppler_thumb(path: Path) -> None:
            _poppler_thumbnail(path, old)

        def pdfium_thumb(path: Path) -> None:
            _render_pdfium_thumbnail(path, new)

        # Warm both paths and compare outputs outside the timed sections.
        for source, path in zip(paths, inputs, strict=True):
            text = extract_text(path)
            pdfium_thumb(path)
            if not args.compare_poppler:
                continue
            same_text = _poppler_text(path).split() == text.split()
            poppler_thumb(path)
            with Image.open(old) as left, Image.open(new) as right:
                diff = ImageChops.difference(left, right.resize(left.size))
                error = max(ImageStat.Stat(diff).mean)
                sys.stdout.write(
                    f"{source.name}: words {'match' if same_text else 'differ'}, "
                    f"{left.size} vs {right.size}, max channel MAE {error:.2f}\n",
                )
        _compare(
            "Text",
            inputs,
            args.runs,
            _poppler_text if args.compare_poppler else None,
            extract_text,
        )
        _compare(
            "Thumbnail",
            inputs,
            args.runs,
            poppler_thumb if args.compare_poppler else None,
            pdfium_thumb,
        )


if __name__ == "__main__":
    main()
