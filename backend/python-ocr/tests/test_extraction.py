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


def indian_card(title):
    """Laid out like a common Indian card: a logo band, then name, short title, company, address, then contacts."""
    return card((40, 30, 60, "EVERGREEN"), (300, 30, 40, "MUTUAL ASSURANCE"), (300, 80, 20, "A EVERGREEN HOLDINGS COMPANY"),
                (40, 150, 34, "Rohan Verma"), (40, 192, 22, title),
                (40, 250, 30, "Evergreen Mutual Assurance Company Limited"),
                (40, 290, 26, "Lotus Plaza, 3rd Floor, Station Road, Kolkata - 700001"),
                (40, 360, 26, "+91 98765 43210"), (500, 360, 26, "/EvergreenMutual"), (500, 400, 26, "@evergreenmutual"),
                (500, 440, 26, "evergreenmutual.example"))


@pytest.mark.parametrize("title", ["Sr. ARDM", "Sr ARDM", "AVP", "Sr. XKLM", "Deputy Branch Head"])
def test_short_job_titles_under_the_name(title):
    f = extract(indian_card(title), default_region="IN,GB")
    assert value(f, "designation") == title
    assert value(f, "fullName") == "Rohan Verma"
    assert title not in f["additionalInfo"]


def test_indian_card_fields():
    f = extract(indian_card("Sr. ARDM"), default_region="IN,GB")
    assert value(f, "company") == "Evergreen Mutual Assurance Company Limited"
    assert (value(f, "city"), value(f, "state"), value(f, "country")) == ("Kolkata", "West Bengal", "India")
    assert [(p["e164"], p["label"]) for p in f["phones"]] == [("+919876543210", "mobile")]
    assert [o["value"] for o in f["otherLinks"]] == ["/EvergreenMutual", "@evergreenmutual"]
    assert f["additionalInfo"] == "A EVERGREEN HOLDINGS COMPANY"  # logo words that repeat the company name are left out


@pytest.mark.parametrize("pin,state", [("110001", "Delhi"), ("400001", "Maharashtra"), ("403001", "Goa"), ("737101", "Sikkim"),
                                       ("560001", "Karnataka"), ("247667", None)])
def test_state_from_the_pin_code(pin, state):
    f = extract(card((0, 0, 40, "Meera Iyer"), (0, 80, 26, f"12 MG Road, Some Town - {pin}")), default_region="IN,GB")
    assert value(f, "state") == state  # PIN codes shared by two states give no state
    assert value(f, "country") == "India"


def test_uk_postcode_gives_the_country():
    f = extract(card((0, 0, 40, "Tom Hale"), (0, 80, 26, "4 Mill Lane, Leeds LS1 4DY")), default_region="GB,IN")
    assert (value(f, "city"), value(f, "country")) == ("Leeds", "United Kingdom")


def test_country_from_the_phone_code_is_marked_for_checking():
    f = extract(card((0, 0, 40, "Tom Hale"), (0, 80, 26, "+44 20 7946 0018")), default_region="GB,IN")
    assert (value(f, "country"), f["country"]["certainty"]) == ("United Kingdom", "weak")


def test_a_line_under_a_name_is_not_a_title_without_a_clue():
    f = extract(card((0, 0, 40, "Priya Nair"), (0, 45, 24, "Bright Futures"), (0, 120, 26, "priya@brightfutures.example")))
    assert f["designation"] is None


def plant_card():
    """An older Indian works card: logo column on the left, details on the right, one area code then bare local numbers."""
    return card((530, 220, 58, "Kiran Desai"), (170, 290, 54, "Meridian"), (530, 282, 34, "Asst. Manager (Elec.) PQR"),
                (120, 344, 36, "Industries Limited"), (530, 345, 34, "Village-Rampur, Post-Khera,"),
                (530, 383, 33, "Valley-Port Road,"), (120, 421, 34, "Coastal Refining"),
                (530, 420, 31, "Dist. Surat (Gujarat), Pin: 395 007."), (192, 460, 32, "Division"),
                (530, 470, 29, "Phones: 0261-555101 to 555110, 555199"), (530, 509, 31, "Phone: (D) 555107"),
                (530, 547, 26, "Telefax:0261-555189/555099"))


def test_older_indian_works_card():
    f = extract(plant_card(), default_region="IN,GB")
    assert value(f, "fullName") == "Kiran Desai"
    assert value(f, "company") == "Meridian Industries Limited"
    assert value(f, "department") == "Coastal Refining Division"
    assert value(f, "designation") == "Asst. Manager (Elec.) PQR"
    assert value(f, "address") == "Village-Rampur, Post-Khera, Valley-Port Road, Dist. Surat (Gujarat), Pin: 395 007."
    assert (value(f, "city"), value(f, "state"), value(f, "country")) == ("Surat", "Gujarat", "India")
    assert [(p["value"], p["label"]) for p in f["phones"]] == [
        ("+91 261 555101", "office"), ("+91 261 555199", "office"), ("+91 261 555107", "direct"),
        ("+91 261 555189", "fax"), ("+91 261 555099", "fax")]  # 555110 ends a range of lines, so it is not listed
    assert f["additionalInfo"] == ""


def test_a_pin_code_is_not_taken_for_a_local_number():
    f = extract(card((0, 0, 40, "Meera Iyer"), (0, 60, 26, "Tel: 0261-555101"), (0, 100, 26, "12 MG Road, Surat - 395001")),
                default_region="IN,GB")
    assert [p["value"] for p in f["phones"]] == ["+91 261 555101"]


def form_card():
    """A visiting-card request form: labels on the left, values on the right, one row each."""
    return card((90, 200, 36, "Request for Visiting Cards."), (590, 246, 20, "Date: 11 May 2015"),
                (42, 288, 20, "Company"), (358, 285, 20, "Northwind Telecom Ltd."),
                (42, 326, 18, "Emp. Code"), (358, 326, 17, "12345678"),
                (44, 411, 14, "Name as reqd. on the card"), (314, 414, 8, ":"), (360, 410, 14, "ANIL MEHRA"),
                (43, 457, 17, "Designation reqd.on the card"), (360, 458, 14, "SR. MANAGER"),
                (44, 506, 14, "Department to be printed on the card"), (360, 505, 14, "CONSTRUCTION"),
                (43, 559, 14, "Office Address"), (360, 559, 14, "NORTHWIND TELECOM LIMITED, I* FLOOR,"),
                (315, 577, 14, "PARK VIEW, CIVIL LINES, JODHPUR, RAJASTHAN"), (312, 594, 17, "-342003"),
                (42, 646, 18, "Tel. No. -"), (43, 684, 15, "Mobile"), (403, 684, 14, "+91-9876543210"),
                (41, 736, 18, "E-mail"), (360, 739, 14, "anil.mehra@northwind.example"),
                (42, 772, 17, "Website"), (360, 773, 14, "WWW.NORTHWIND.EXAMPLE"),
                (40, 890, 21, "Sign.Emp."), (358, 890, 19, "Sign.HOD"), (585, 891, 17, "Sign.HR/Admin."))


def test_labelled_form():
    f = extract(form_card(), default_region="IN,GB")
    assert value(f, "fullName") == "ANIL MEHRA"
    assert value(f, "company") == "Northwind Telecom Ltd."
    assert value(f, "designation") == "SR. MANAGER"
    assert value(f, "department") == "CONSTRUCTION"
    assert value(f, "address") == "NORTHWIND TELECOM LIMITED, 1st FLOOR, PARK VIEW, CIVIL LINES, JODHPUR, RAJASTHAN -342003"
    assert (value(f, "city"), value(f, "state"), value(f, "country")) == ("JODHPUR", "Rajasthan", "India")
    assert [(p["e164"], p["label"]) for p in f["phones"]] == [("+919876543210", "mobile")]  # not the employee code
    assert value(f, "website") == "WWW.NORTHWIND.EXAMPLE"
    assert [e["value"] for e in f["emails"]] == ["anil.mehra@northwind.example"]
    assert f["otherLinks"] == []
    assert "Emp. Code: 12345678" in f["additionalInfo"].splitlines()
    assert "Designation" not in f["additionalInfo"]


@pytest.mark.parametrize("text", ["Designation reqd.on the card", "Sign.HR/Admin.", "Approved by.me", "Ref.no 12"])
def test_words_joined_by_a_dot_are_not_web_addresses(text):
    f = extract(card((0, 0, 40, "Asha Rao"), (0, 60, 26, text)))
    assert f["website"] is None and f["otherLinks"] == []


def test_two_labels_are_not_enough_for_a_form():
    f = extract(card((0, 0, 40, "Grace Okafor"), (0, 60, 26, "Operations Director"),
                     (0, 120, 20, "Mobile"), (200, 120, 20, "07700 900123"), (0, 160, 20, "Email"), (200, 160, 20, "grace@harbour.example")))
    assert value(f, "fullName") == "Grace Okafor" and value(f, "designation") == "Operations Director"
