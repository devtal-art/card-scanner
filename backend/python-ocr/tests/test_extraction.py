"""Rules engine tests. They use made-up OCR output, so no models are loaded."""
import pytest

from processors.contact_extraction import extract, merge


def card(*rows, score=0.99):
    """rows: (x, y, height, text)."""
    return [{"text": t, "score": score, "box": [[x, y], [x + len(t) * h // 2, y], [x + len(t) * h // 2, y + h], [x, y + h]]}
            for x, y, h, t in rows]


def value(fields, name):
    return fields[name]["value"] if fields[name] else None


def test_first_line_is_not_assumed_to_be_the_name():
    f = extract(card((50, 40, 70, "HARBOUR & PINE"), (50, 150, 40, "Grace Okafor"), (50, 195, 26, "Operations Director"),
                     (50, 300, 26, "grace@harbourpine.example")))
    assert value(f, "fullName") == "Grace Okafor"
    assert value(f, "company") == "HARBOUR & PINE"
    assert value(f, "designation") == "Operations Director"


def test_multiple_phones_and_emails_with_labels():
    f = extract(card((0, 0, 30, "T: 020 7946 0018 | M: 07700 900 123"), (0, 40, 30, "F: +44 20 7946 0019"),
                     (0, 80, 30, "a@one.example | b@one.example")))
    assert [(p["e164"], p["label"]) for p in f["phones"]] == [
        ("+442079460018", "office"), ("+447700900123", "mobile"), ("+442079460019", "fax")]
    assert [e["value"] for e in f["emails"]] == ["a@one.example", "b@one.example"]


def test_missing_information_stays_missing():
    f = extract(card((0, 0, 50, "Hannah Lindqvist"), (0, 80, 30, "hannah@gmail.com")))
    assert value(f, "fullName") == "Hannah Lindqvist"
    for name in ("company", "website", "address", "city", "country", "designation", "linkedin"):
        assert f[name] is None
    assert f["phones"] == []


def test_blank_card_gives_no_values():
    f = extract([])
    assert not any(v for v in f.values())


def test_registration_numbers_are_not_phones():
    f = extract(card((0, 0, 30, "VAT No. GB 123456789"), (0, 40, 30, "Company No. 01234567")))
    assert f["phones"] == []


def test_name_and_title_on_one_line():
    f = extract(card((0, 0, 40, "Dr. Amara Diallo, Chief Scientist"), (0, 80, 30, "Helix Labs Ltd")))
    assert value(f, "fullName") == "Dr. Amara Diallo"
    assert value(f, "designation") == "Chief Scientist"
    assert value(f, "company") == "Helix Labs Ltd"


def test_company_named_after_a_person():
    f = extract(card((0, 0, 60, "Arthur Bell Ltd"), (0, 90, 40, "Joan Mercer"), (0, 140, 28, "Partner"),
                     (0, 220, 28, "joan@arthurbell.example")))
    assert value(f, "company") == "Arthur Bell Ltd"
    assert value(f, "fullName") == "Joan Mercer"


def test_address_on_several_lines():
    f = extract(card((0, 0, 50, "Ines Duarte"), (0, 200, 28, "Suite 4, 220 Market Street"), (0, 232, 28, "Austin, TX 78701"),
                     (0, 264, 28, "USA")))
    assert value(f, "address") == "Suite 4, 220 Market Street, Austin, TX 78701, USA"
    assert (value(f, "city"), value(f, "state"), value(f, "country")) == ("Austin", "TX", "United States")


def test_phone_region_comes_from_the_card():
    f = extract(card((0, 0, 30, "(212) 555-0147"), (0, 40, 30, "New York, NY 10118")), default_region="GB")
    assert f["phones"][0]["e164"] == "+12125550147"


@pytest.mark.parametrize("rows,expected", [
    (["98765 43210"], "+919876543210"),                       # ten digits without a 0
    (["098765 43210"], "+919876543210"),                      # 09 is not an ordinary UK number
    (["91-98765 43210"], "+919876543210"),
    (["07700 900123"], "+447700900123"),
    (["020 7946 0018", "London SW1A 1AA"], "+442079460018"),
    (["020 2612 3456", "Pune - 411001"], "+912026123456"),    # the same shape as a London number
    (["020 2612 3456", "www.studio.co.in"], "+912026123456"),
    (["020 2612 3456", "+91 98765 43210"], "+912026123456"),  # the other number shows the country
    (["98765 43210", "London SW1A 1AA"], "+919876543210"),    # an Indian mobile on a UK card
])
def test_uk_and_indian_numbers_are_told_apart(rows, expected):
    f = extract(card(*[(0, 40 * i, 30, t) for i, t in enumerate(rows)]), default_region="GB,IN")
    assert f["phones"][0]["e164"] == expected
    assert len(f["phones"]) == sum(t.replace("+", "")[0].isdigit() for t in rows)


def test_number_that_fits_both_countries_is_marked_for_checking():
    phone = extract(card((0, 0, 30, "07911 123456")), default_region="GB,IN")["phones"][0]
    assert (phone["e164"], phone["certainty"]) == ("+447911123456", "weak")


def test_social_links():
    f = extract(card((0, 0, 30, "linkedin.com/in/someone"), (0, 40, 30, "instagram.com/shop"), (0, 80, 30, "www.shop.example")))
    assert value(f, "linkedin") == "linkedin.com/in/someone"
    assert value(f, "website") == "www.shop.example"
    assert [o["value"] for o in f["otherLinks"]] == ["instagram.com/shop"]


def test_joined_emails_are_flagged_as_uncertain():
    f = extract(card((0, 0, 30, "tomas@baltic.examplesales@baltic.example")))
    assert all(e["certainty"] == "weak" for e in f["emails"])


def test_ocr_confidence_is_passed_through_unchanged():
    f = extract(card((0, 0, 30, "x@one.example"), score=0.6123))
    assert f["emails"][0]["ocrConfidence"] == 0.6123


FRONT = card((0, 0, 50, "Sofia Marchetti"), (0, 60, 28, "Marketing Manager"), (0, 160, 28, "sofia@alder.example"), (0, 200, 28, "www.alder.example"))


def test_double_sided_merge_and_conflicts():
    back = card((0, 0, 50, "Sofia Marchetti"), (0, 60, 28, "Marketing Director"), (0, 160, 28, "sofia@alder.example"),
                (0, 200, 28, "+44 7700 900 111"))
    merged = merge(extract(FRONT), extract(back))
    assert merged["conflicts"] == [{"field": "designation", "front": "Marketing Manager", "back": "Marketing Director"}]
    assert merged["fields"]["fullName"]["side"] == "front"
    assert len(merged["fields"]["emails"]) == 1
    assert merged["fields"]["phones"][0]["side"] == "back"


def test_single_side_has_no_conflicts():
    assert merge(extract(FRONT), None)["conflicts"] == []
