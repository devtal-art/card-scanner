"""Reads the synthetic cards with the real models, from photo to contact fields."""
import json
from pathlib import Path

import pytest

import config
from processors.card_reader import CardReader
from processors.contact_extraction import extract, squash
from processors.image_preprocessing import decode, prepare

CARDS = Path(__file__).resolve().parents[3] / "test-data" / "cards"
TRUTH = json.loads((CARDS / "ground_truth.json").read_text(encoding="utf-8"))
if not (config.MODELS / "PP-OCRv6_small_rec.onnx").exists():
    pytest.skip("The models are not downloaded. Run: npm run setup", allow_module_level=True)


@pytest.fixture(scope="module")
def reader():
    return CardReader()


@pytest.mark.parametrize("name", TRUTH)
def test_every_field_is_read(reader, name):
    image, _ = prepare(decode((CARDS / f"{name}.jpg").read_bytes()), reader.orientation)
    fields = extract(reader.read(image)[0], "GB,IN")
    for field, want in TRUTH[name].items():
        got = fields[field]
        if isinstance(want, list):
            assert sorted(item.get("e164") or item["value"] for item in got) == sorted(want), field
        else:
            assert squash(got["value"] if got else "") == squash(want), field


@pytest.mark.parametrize("name,angle", [("01_flat", 0), ("09_rotated90", None), ("10_upside_down", 180)])
def test_turned_cards_are_noticed(reader, name, angle):
    found, _ = reader.orientation(decode((CARDS / f"{name}.jpg").read_bytes()))
    assert found == angle if angle is not None else found in (90, 270)
