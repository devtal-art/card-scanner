"""Photo quality and preprocessing tests on the synthetic cards. No OCR models are loaded."""
from pathlib import Path

import numpy as np
import pytest

from processors import image_preprocessing as imaging

CARDS = Path(__file__).resolve().parents[3] / "test-data" / "cards"


def load(name):
    return imaging.decode((CARDS / f"{name}.jpg").read_bytes())


def codes(name):
    return {w["code"] for w in imaging.assess_quality(load(name))["warnings"]}


@pytest.mark.parametrize("name", ["01_flat", "01_photo", "02_photo", "03_photo", "04_back_photo", "05_flat"])
def test_good_photos_have_no_warnings(name):
    assert codes(name) == set()


@pytest.mark.parametrize("name,code", [("07_blurry", "blurry"), ("08_dark", "too_dark"), ("11_cropped", "cropped")])
def test_poor_photos_are_flagged(name, code):
    assert code in codes(name)


def test_blank_photo_is_flagged():
    quality = imaging.assess_quality(np.full((900, 1200, 3), 180, np.uint8))
    assert [w["code"] for w in quality["warnings"]] == ["no_card"]


def test_perspective_is_corrected_and_original_untouched():
    img = load("01_photo")
    before = img.copy()
    out, meta = imaging.prepare(img)
    assert "perspective" in meta["steps"]
    assert 1.6 < out.shape[1] / out.shape[0] < 1.9
    assert np.array_equal(img, before)


def test_printed_panel_is_not_mistaken_for_the_card():
    img = load("01_flat")
    img[:, :620] = 255 - img[:, :620]  # half the card is a solid panel with text on both halves
    assert imaging.find_card(img) is None


@pytest.mark.parametrize("data", [b"", b"not an image", b"GIF89a" + b"\0" * 40, b"\xff\xd8\xff" + b"\0" * 20])
def test_bad_files_are_rejected(data):
    with pytest.raises(imaging.ImageError):
        imaging.decode(data)
