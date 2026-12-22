import shutil
import sys
from pathlib import Path

import pytest

from paperless_testing import benchmark_pdf


def test_quality_distinguishes_typography_from_reading_order() -> None:
    score = benchmark_pdf._Quality()
    score.record("file name", "\u202b\ufb01le\u202c\nname")
    score.record("one two", "two one")

    assert score.literal_matches == 0
    assert score.normalized_matches == 1
    assert score.word_errors == 2
    assert score.words == 4


def test_quality_counts_insertions_on_empty_pages() -> None:
    score = benchmark_pdf._Quality()
    score.record("", "extra")
    assert score.char_errors == 5
    assert score.word_errors == 1
    assert benchmark_pdf._rate(score.char_errors, score.chars) == "n/a"

    score.record("exact", "exact")
    assert benchmark_pdf._rate(score.char_errors, score.chars) == "100.00%"


def test_custom_quality_requires_reference_without_external_tools(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    original = Path(__file__).parent / "samples" / "mail" / "first.pdf"
    pdf = shutil.copyfile(original, tmp_path / "custom.pdf")
    monkeypatch.setenv("PATH", "")
    monkeypatch.setattr(sys, "argv", ["benchmark_pdf", "--quality", str(pdf)])
    with pytest.raises(SystemExit, match="2"):
        benchmark_pdf.main()
    assert "custom.pdf.txt" in capsys.readouterr().err

    (tmp_path / "custom.pdf.txt").write_text(
        "first PDF to be merged.\n",
        encoding="utf-8",
    )
    benchmark_pdf.main()
    output = capsys.readouterr().out
    assert "PDFium: literal 1/1, normalized 1/1, CER 0.00%, WER 0.00%" in output
