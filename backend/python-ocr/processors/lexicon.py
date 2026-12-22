"""Word lists used by the rules engine. Extend these when a real card is misread."""
import re

TITLE_WORDS = set("""manager director officer executive president chairman chairwoman chairperson chair founder cofounder owner
partner principal head lead leader chief ceo cto cfo coo cmo cio vp svp evp md engineer developer architect designer analyst
consultant advisor adviser specialist coordinator administrator assistant associate representative rep agent broker buyer
planner supervisor technician scientist researcher professor lecturer teacher doctor surgeon physician nurse dentist
pharmacist lawyer solicitor attorney barrister counsel paralegal notary accountant auditor bookkeeper controller treasurer
secretary receptionist editor journalist writer photographer producer strategist recruiter trainer coach therapist
estimator surveyor inspector merchandiser salesperson realtor proprietor intern apprentice foreman chef
gm dgm agm avp ardm rdm bdm bde asm rsm zsm abm tsm hod""".split())  # short forms common on Indian cards

# A short line that opens with one of these, printed under a name, is a job title even when the rest is unknown ("Sr. XYZ").
SENIORITY_WORDS = {"sr", "snr", "senior", "jr", "junior", "asst", "assistant", "dy", "dep", "deputy", "addl", "additional",
                   "jt", "joint", "chief", "principal", "regional", "zonal", "area", "branch", "general"}

TITLE_PHRASES = ["head of", "vice president", "account manager", "sales executive", "managing director", "co-founder",
                 "business development", "customer success", "key account", "team leader"]

# Words that open slogans, greetings and card templates, never a person's name.
NOT_NAME_WORDS = set("""merry christmas happy welcome thank thanks every better more your you our we visit visits saves save heals
quality best free call email website address name scan follow offer discount open hours""".split())

DEPARTMENT_NAMES = {"sales", "marketing", "finance", "human resources", "hr", "operations", "engineering", "procurement",
                    "purchasing", "logistics", "legal", "customer service", "customer support", "research and development",
                    "r&d", "information technology", "administration", "accounts", "production", "quality assurance",
                    "business development", "public relations", "communications"}
DEPARTMENT_KEYWORDS = {"department", "dept", "division", "directorate", "faculty", "unit", "plant", "works"}
DEPARTMENT_RE = re.compile(r"\b(department|dept\.?|division|directorate|faculty)\b", re.I)

COMPANY_SUFFIX_RE = re.compile(
    r"(?:^|[\s,])(ltd|limited|llc|l\.l\.c|llp|inc|incorporated|corp|corporation|plc|gmbh|ag|kg|sarl|s\.a\.r\.l|sas|s\.a|"
    r"s\.p\.a|spa|srl|s\.r\.l|bv|b\.v|nv|n\.v|oy|ab|a/s|aps|uab|sia|oü|sp\.? ?z ?o\.?o|pty|pvt|pte|sdn bhd)\.?\)?$", re.I)
COMPANY_PREFIX_RE = re.compile(r"^(uab|sia|as|oü|ab)\s+[\"“„']?\w", re.I)
# A company line made only of these has lost its distinctive part, usually printed on the line above: "Meridian" over "Industries Limited".
GENERIC_COMPANY_WORDS = {"limited", "ltd", "pvt", "private", "inc", "llp", "llc", "plc", "corp", "corporation", "co", "the", "and",
                         "of", "india", "uk"}
COMPANY_WORDS = set("""group holdings company co studio studios agency solutions services systems technologies technology
partners associates consulting consultants logistics foods wholesale trading traders industries international enterprises
ventures capital bank hospital clinic university college school institute foundation association council restaurant cafe
bakery hotel motors construction builders properties estates media press publishing design designs labs laboratories
software digital networks energy supplies distribution distributors imports exports pharmaceuticals architects""".split())

STREET_RE = re.compile(
    r"\b(street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|close|court|ct|square|sq|place|pl|terrace|"
    r"crescent|parade|quay|wharf|highway|hwy|parkway|pkwy|row|mews|hill|park|estate|suite|ste|floor|fl|unit|building|bldg|"
    r"house|tower|plaza|p\.?o\.? box|gatvė|g|pr|straße|strasse|str|platz|rue|via|calle|ulica|ul|iela|industrial)\b\.?", re.I)

POSTCODE_RES = {
    "IN": re.compile(r"\b(?:pin(?: ?code)?|pincode)\s*(?:no\.?)?\s*[:.-]?\s*[1-9]\d{2} ?\d{3}\b", re.I),  # "Pin: 395 007"
    "GB": re.compile(r"\b(?:GIR ?0AA|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\b"),
    "CA": re.compile(r"\b[ABCEGHJ-NPRSTVXY]\d[A-Z] ?\d[A-Z]\d\b"),
    "US": re.compile(r"\b[A-Z]{2},? \d{5}(?:-\d{4})?\b"),
    "PREFIXED": re.compile(r"\b(?:LT|LV|EE|PL|DE|D|FR|F|CH|AT|A|NL|SE|FI|DK|CZ|SK)-\d{2,3}[- ]?\d{1,3}(?!\d)"),
    "NL": re.compile(r"\b\d{4} ?[A-Z]{2}\b"),
    "PL": re.compile(r"\b\d{2}-\d{3}\b"),
    "PLAIN": re.compile(r"\b\d{5,6}\b"),
}

# First digits of an Indian PIN code and their state. Codes shared by two states are left out on purpose.
_PIN_STATES = """
11 Delhi|12 13 Haryana|14 15 Punjab|160 Chandigarh|17 Himachal Pradesh|18 19 Jammu and Kashmir|194 Ladakh
20 21 22 23 25 27 28 Uttar Pradesh|246 248 249 263 Uttarakhand|30 31 32 33 34 Rajasthan|36 37 38 39 Gujarat
40 41 42 43 44 Maharashtra|403 Goa|45 46 47 48 Madhya Pradesh|49 Chhattisgarh|50 Telangana|51 52 53 Andhra Pradesh
56 57 58 59 Karnataka|60 61 62 63 64 Tamil Nadu|67 68 69 Kerala|70 71 72 73 74 West Bengal|737 Sikkim
744 Andaman and Nicobar Islands|75 76 77 Odisha|78 Assam|790 791 792 Arunachal Pradesh|793 794 Meghalaya|795 Manipur
796 Mizoram|797 798 Nagaland|799 Tripura|80 84 85 Bihar|82 83 Jharkhand
"""
PIN_STATES = {code: name for row in _PIN_STATES.replace("\n", "|").split("|") if row.strip()
              for name in [re.sub(r"^[\d ]+", "", row.strip())] for code in re.findall(r"\d+", row)}


def pin_state(pin: str) -> str | None:
    """State for a six-digit PIN code: the longest matching prefix wins, so 737 (Sikkim) beats 73 (West Bengal)."""
    return PIN_STATES.get(pin[:3]) or PIN_STATES.get(pin[:2])


# "Pune - 411001" or "Mumbai 400 001"
INDIAN_PIN_RE = re.compile(r"[A-Za-z]{3,}\)?\s*[-–,:.]?\s*[1-9]\d{2} ?\d{3}\b(?!\s*\d)")
INDIAN_STATES = sorted(set(PIN_STATES.values()) | {"Puducherry", "Pondicherry", "Daman", "Lakshadweep"}, key=len, reverse=True)
# Words of Indian rural and industrial addresses: "Village-Rampur, Post-Khera, Dist. Surat"
INDIAN_PLACE_RE = re.compile(r"\b(village|vill|post|p\.o|dist|district|taluka|tal|tehsil|mandal|near|opp|nagar|marg|sector|plot|"
                             r"gidc|midc|colony|chowk|bazar|bazaar|society|complex|phase|block|main road)\b\.?", re.I)

US_STATES = set("""AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND
OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY""".split())

# ISO region | country name | other spellings seen on cards
_COUNTRY_TABLE = """
GB|United Kingdom|uk,u.k.,great britain,england,scotland,wales,northern ireland
US|United States|united states of america,usa,u.s.a.,us
CA|Canada
MX|Mexico
IE|Ireland
FR|France
DE|Germany|deutschland
ES|Spain|españa
PT|Portugal
IT|Italy|italia
NL|Netherlands|the netherlands,nederland
BE|Belgium
CH|Switzerland
AT|Austria
PL|Poland|polska
LT|Lithuania|lietuva
LV|Latvia|latvija
EE|Estonia|eesti
UA|Ukraine
RO|Romania
BG|Bulgaria
HU|Hungary
CZ|Czech Republic|czechia
SK|Slovakia
SI|Slovenia
HR|Croatia
RS|Serbia
GR|Greece
CY|Cyprus
MT|Malta
SE|Sweden
NO|Norway
DK|Denmark
FI|Finland
IS|Iceland
TR|Turkey|türkiye
IN|India
PK|Pakistan
BD|Bangladesh
LK|Sri Lanka
CN|China
HK|Hong Kong
JP|Japan
KR|South Korea
SG|Singapore
MY|Malaysia
TH|Thailand
VN|Vietnam
ID|Indonesia
PH|Philippines
AU|Australia
NZ|New Zealand
AE|United Arab Emirates|uae,u.a.e.
SA|Saudi Arabia
QA|Qatar
KW|Kuwait
IL|Israel
EG|Egypt
ZA|South Africa
NG|Nigeria
KE|Kenya
GH|Ghana
MA|Morocco
BR|Brazil
AR|Argentina
CL|Chile
CO|Colombia
"""
COUNTRIES: dict[str, tuple[str, str]] = {}
TLD_REGION = {"uk": "GB"}
# Endings widely used as generic domains say nothing about the country.
_GENERIC_TLDS = {"co", "us", "in", "is", "ai", "me", "tv", "io"}
for _row in _COUNTRY_TABLE.strip().splitlines():
    _iso, _name, *_rest = _row.split("|")
    for _spelling in [_name.lower(), *(_rest[0].split(",") if _rest else [])]:
        COUNTRIES[_spelling.rstrip(".")] = (_name, _iso)
    if _iso.lower() not in _GENERIC_TLDS:
        TLD_REGION[_iso.lower()] = _iso

FREE_MAIL = {"gmail", "googlemail", "outlook", "hotmail", "live", "yahoo", "icloud", "aol", "proton", "protonmail", "gmx",
             "mail", "inbox", "msn"}

SOCIAL_HOSTS = ("twitter.com", "x.com", "facebook.com", "fb.com", "instagram.com", "youtube.com", "tiktok.com", "github.com",
                "behance.net", "dribbble.com", "wa.me", "t.me", "pinterest.com", "threads.net", "medium.com", "xing.com")
