"""Turn OCR lines into contact fields using patterns, dictionaries and layout. No AI service is involved.

Every value reports two separate things:
  ocrConfidence  PaddleOCR's recognition score for the text it came from (lowest line used).
  certainty      how strongly the rules support the field choice: "strong", "moderate" or "weak",
                 with the reason in `basis`. It is a category on purpose: the rules have no
                 calibrated probability, so none is shown.
Fields that are not on the card stay empty. Nothing is guessed from an email domain.
"""
import math
import re
from dataclasses import dataclass
from difflib import SequenceMatcher

import phonenumbers

import config
from processors import lexicon as lx

SCALARS = ["fullName", "company", "designation", "department", "website", "address", "city", "state", "country", "linkedin"]
LISTS = ["phones", "emails", "otherLinks"]
RANK = {"weak": 0, "moderate": 1, "strong": 2}

EMAIL_RE = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
URL_RE = re.compile(r"(?<![@\w.-])(?:https?://)?(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:/[^\s,|;]*)?", re.I)
HANDLE_RE = re.compile(r"(?<![\w.])@[A-Za-z][\w.]{2,}")
REGISTRATION_RE = re.compile(
    r"\b(vat|company (?:no|number|reg)|reg(?:istration|istered)?\.? (?:no|number|in)|iban|swift|bic|eori|tax id)\b", re.I)
HONORIFIC_RE = re.compile(r"^(mr|mrs|ms|miss|mx|dr|prof|sir|eng|ing)\.?\s+", re.I)
CREDENTIAL_RE = re.compile(r"[,\s]+(phd|ph\.d\.?|mba|msc|bsc|md|cpa|acca|fca|aca|esq\.?|jr\.?|sr\.?|pmp|riba|obe|mbe)\.?$", re.I)
SEPARATOR_RE = re.compile(r"\s*[|•·●■▪]\s*|\s{3,}")
ZERO_RE = re.compile(r"(?<=\d)[oO](?=[\d ]*\d)(?![\w.]*@)|(?<=[-\s+(])[oO](?=\d{2,}\b(?![@.]))")
PHONE_LABELS = [
    ("fax", re.compile(r"\b(fax|f)\b\s*[:.)]?\s*$", re.I)),
    ("mobile", re.compile(r"\b(mobile|mob|cell|cellular|m|c)\b\s*[:.)]?\s*$", re.I)),
    ("whatsapp", re.compile(r"\bwhats\s?app\b\s*[:.)]?\s*$", re.I)),
    ("direct", re.compile(r"\b(direct(?: dial| line)?|ddi|d)\b\s*[:.)]?\s*$", re.I)),
    ("office", re.compile(r"\b(telephone|tel|phone|office|switchboard|t|p|o)\b\s*[:.)]?\s*$", re.I)),
]


@dataclass(eq=False)
class Line:
    text: str
    score: float
    x0: float
    y0: float
    x1: float
    y1: float
    used: bool = False

    @property
    def height(self):
        return self.y1 - self.y0


def _straighten(raw: list[dict]) -> list[dict]:
    """Undo a slight tilt. Otherwise boxes of neighbouring lines overlap and "directly above" cannot be judged."""
    angles = sorted(math.atan2(b[1][1] - b[0][1], b[1][0] - b[0][0]) for b in (item["box"] for item in raw) if b[1][0] - b[0][0] > 1)
    angle = angles[len(angles) // 2] if angles else 0
    if not math.radians(0.5) < abs(angle) < math.radians(20):
        return raw
    cos, sin = math.cos(-angle), math.sin(-angle)
    return [{**item, "box": [[x * cos - y * sin, x * sin + y * cos] for x, y in item["box"]]} for item in raw]


def build_lines(raw: list[dict]) -> list[Line]:
    """OCR boxes to segments in reading order. Text split by a printed separator becomes several segments."""
    out = []
    raw = _straighten(raw)
    for item in raw:
        # Old-style zeros are often read as "o": fix them only at the start of or inside a digit run.
        item = {**item, "text": ZERO_RE.sub("0", item["text"])}
        xs, ys = [p[0] for p in item["box"]], [p[1] for p in item["box"]]
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        total, at = max(1, len(item["text"])), 0
        for part in filter(str.strip, SEPARATOR_RE.split(item["text"])):
            start = item["text"].find(part, at)
            at = start + len(part)
            out.append(Line(part.strip(), item["score"], x0 + (x1 - x0) * start / total, y0, x0 + (x1 - x0) * at / total, y1))
    out.sort(key=lambda l: ((l.y0 + l.y1) / 2, l.x0))
    # Group into rows so left and right columns read in a stable order.
    rows: list[list[Line]] = []
    for line in out:
        centre = (line.y0 + line.y1) / 2
        if rows and abs(centre - sum((l.y0 + l.y1) / 2 for l in rows[-1]) / len(rows[-1])) < 0.45 * line.height:
            rows[-1].append(line)
        else:
            rows.append([line])
    return [line for row in rows for line in sorted(row, key=lambda l: l.x0)]


def squash(text: str) -> str:
    """Lower-case letters and digits only, for comparisons. Keeps accented and non-Latin letters."""
    return re.sub(r"[\W_]", "", text.casefold())


def result(value, lines, certainty, basis):
    lines = lines if isinstance(lines, list) else [lines]
    return {"value": value, "ocrConfidence": round(min(l.score for l in lines), 4), "certainty": certainty, "basis": basis}


def _host(url: str) -> str:
    return re.sub(r"^https?://|/.*$", "", url.lower()).removeprefix("www.")


def _domain_label(domain: str) -> str:
    parts = domain.lower().split(".")
    if len(parts) > 2 and parts[-2] in {"co", "com", "org", "net", "ac", "gov"}:
        parts = parts[:-1]
    return squash(parts[-2] if len(parts) > 1 else parts[0])


def _words(text: str) -> list[str]:
    return re.findall(r"[^\W\d_]+(?:['’.-][^\W\d_]+)*\.?", text)


# ---------------------------------------------------------------- patterns

def extract_links(lines, out):
    for line in lines:
        rest = re.sub(r"\s*@\s*", "@", line.text) if re.search(r"\S\s?@\s?\S+\.\w", line.text) else line.text
        for m in list(EMAIL_RE.finditer(rest)):
            value = m.group().strip(".'-").lower()
            if value not in [e["value"] for e in out["emails"]]:
                # No gap before the next "@" means the separator between two addresses was not read.
                joined = rest[m.end():m.end() + 1] == "@"
                out["emails"].append(result(value, line, "weak" if joined else "strong",
                                            "Two addresses may be joined together" if joined else "Email pattern"))
            line.used = True
            rest = rest.replace(m.group(), " ")
        for m in list(URL_RE.finditer(rest)):
            url = m.group().rstrip(".,/")
            host = _host(url)
            labelled = bool(re.match(r"https?://|www\.", url, re.I)) or "/" in url
            if not labelled and (len(host.split(".")[0]) < 3 or url != url.lower()):
                continue  # "B.Sc", "S.r.l" and similar
            if host.endswith("linkedin.com"):
                if not out["linkedin"]:
                    out["linkedin"] = result(url, line, "strong", "LinkedIn address")
            elif any(host == h or host.endswith("." + h) for h in lx.SOCIAL_HOSTS):
                out["otherLinks"].append(result(url, line, "strong", "Social media address"))
            elif not out["website"]:
                out["website"] = result(url, line, "strong" if labelled else "moderate", "Web address pattern")
            elif host != _host(out["website"]["value"]):
                out["otherLinks"].append(result(url, line, "moderate", "Second web address"))
            line.used = True
            rest = rest.replace(m.group(), " ")
        for m in HANDLE_RE.finditer(rest):
            out["otherLinks"].append(result(m.group(), line, "moderate", "Social media handle"))
            line.used = True


def find_region(lines, out, usual):
    """Country the card itself points to, for phone numbers that have no +code. None when there is no clue."""
    for line in reversed(lines):
        for segment in line.text.split(","):
            hit = lx.COUNTRIES.get(segment.strip(" .").lower())
            if hit:
                return hit[1]
    text = "\n".join(l.text for l in lines)
    if lx.POSTCODE_RES["GB"].search(text):
        return "GB"
    us = lx.POSTCODE_RES["US"].search(text)
    if us and us.group()[:2] in lx.US_STATES:
        return "US"
    domains = [e["value"].split("@")[1] for e in out["emails"]] + ([_host(out["website"]["value"])] if out["website"] else [])
    for domain in domains:
        region = lx.TLD_REGION.get(domain.rsplit(".", 1)[-1])
        if region:
            return region
    if "IN" in usual and (lx.INDIAN_PIN_RE.search(text) or any(d.endswith(".in") for d in domains)):
        return "IN"
    # Another number on the card may show its country.
    codes = {region for region in usual if re.search(rf"\+\s?{phonenumbers.country_code_for_region(region)}\b", text)}
    return codes.pop() if len(codes) == 1 else None


def _fits(match, region) -> bool:
    """A real number of this country, written the way people there write it."""
    printed = match.raw_string.strip(" (")
    if region == "GB" and re.fullmatch(r"07\d{9}", re.sub(r"\D", "", printed)):
        return True  # the shape of every UK mobile, including ones too new for the phone number library
    if not phonenumbers.is_valid_number(match.number):
        return False
    # UK numbers are printed with a leading 0, and 09 is only used for premium lines. Indian mobiles often look like either.
    return region != "GB" or printed.startswith("+") or (printed.startswith("0") and not printed.startswith("09"))


def find_numbers(text, regions):
    """Phone numbers in a line, each with whether it is valid and whether another usual country fits just as well."""
    found = []
    for region in regions:
        for match in phonenumbers.PhoneNumberMatcher(text, region, leniency=phonenumbers.Leniency.POSSIBLE):
            fits = _fits(match, region)
            same = [f for f in found if match.start < f["match"].end and f["match"].start < match.end]
            if not same:
                found.append({"match": match, "fits": fits, "unsure": False})
            elif fits and not any(f["fits"] for f in same):
                found = [f for f in found if f not in same] + [{"match": match, "fits": True, "unsure": False}]
            elif fits and any(f["match"].number != match.number for f in same):
                same[0]["unsure"] = True
    return sorted(found, key=lambda f: f["match"].start)


def extract_phones(lines, out, usual):
    card = find_region(lines, out, usual)
    # The card's own country goes first. The usual ones still count when it is one of them: a card can list two offices.
    regions = [card] if card and card not in usual else sorted(usual, key=lambda r: r != card)
    seen = set()
    for line in lines:
        if REGISTRATION_RE.search(line.text) or "@" in line.text:
            continue
        text = line.text.replace("(0)", " ")
        for item in find_numbers(text, regions):
            match, unsure = item["match"], item["unsure"] and not card
            number = match.number
            if len(str(number.national_number)) < 7:
                continue
            e164 = phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164)
            if e164 in seen:
                continue
            seen.add(e164)
            label = next((name for name, rx in PHONE_LABELS if rx.search(text[:match.start])), "")
            valid = phonenumbers.is_valid_number(number)
            if not label and valid and phonenumbers.number_type(number) == phonenumbers.PhoneNumberType.MOBILE:
                label = "mobile"
            sure = valid or label or match.raw_string.strip().startswith("+")
            basis = "Fits more than one country, so check the country code" if unsure else "Valid phone number" if valid else "Looks like a phone number"
            item = result(phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.INTERNATIONAL), line,
                          "weak" if unsure else "strong" if sure else "moderate", basis)
            out["phones"].append({**item, "label": label, "e164": e164})
            line.used = True


# ---------------------------------------------------------------- address

def _postcode(text):
    for region, pattern in lx.POSTCODE_RES.items():
        m = pattern.search(text)
        if m and not (region == "US" and m.group()[:2] not in lx.US_STATES):
            return region, m
    return None, None


def _address_strength(text: str) -> int:
    region, _ = _postcode(text)
    score = 0 if not region else 1 if region == "PLAIN" else 3
    if lx.STREET_RE.search(text) and re.search(r"\d", text):
        score += 2
    if any(s.strip(" .").lower() in lx.COUNTRIES for s in text.split(",")):
        score += 2
    if re.search(r"\d", text) and "," in text:
        score += 1
    return score


def extract_address(lines, out):
    free = [l for l in lines if not l.used and not REGISTRATION_RE.search(l.text)]
    anchors = [l for l in free if _address_strength(l.text) >= 2]
    if not anchors:
        return
    height = sorted(l.height for l in lines)[len(lines) // 2]
    block = [max(anchors, key=lambda l: _address_strength(l.text))]

    def belongs(line):
        gap = max(line.y0 - max(b.y1 for b in block), min(b.y0 for b in block) - line.y1)
        aligned = any(abs(line.x0 - b.x0) < 2 * height or abs(line.x1 - b.x1) < 2 * height
                      or abs(line.x0 + line.x1 - b.x0 - b.x1) < 3 * height for b in block)
        place = ("," in line.text and line.text.count(" ") <= 3 and line.height < 1.25 * height
                 and not _title_score(line.text) and not lx.COMPANY_SUFFIX_RE.search(line.text))
        return gap < 1.1 * height and aligned and (_address_strength(line.text) >= 1 or place)

    while extra := next((l for l in free if l not in block and belongs(l)), None):
        block.append(extra)
    block.sort(key=lambda l: (l.y0, l.x0))
    for line in block:
        line.used = True

    full = ", ".join(re.sub(r"^(address|addr|office|a)\s*[:.]\s*", "", l.text, flags=re.I).strip(" ,") for l in block)
    region, _ = _postcode(full)
    exact = region and region != "PLAIN"
    out["address"] = result(full, block, "strong" if exact else "moderate", "Postcode found" if exact else "Street or country wording")

    segments = [s.strip(" .") for s in full.split(",") if s.strip(" .")]
    country = None
    for segment in list(segments):
        if hit := lx.COUNTRIES.get(segment.lower()):
            country = hit[0]
            segments.remove(segment)
    if not country and segments:  # "Leeds LS1 4DY United Kingdom"
        for name in sorted(lx.COUNTRIES, key=len, reverse=True):
            if len(name) > 3 and segments[-1].lower().endswith(" " + name):
                country, segments[-1] = lx.COUNTRIES[name][0], segments[-1][:-len(name)].strip()
                break
    if country:
        out["country"] = result(country, block, "strong", "Country named on the card")

    city = None
    for i, segment in enumerate(segments):
        region, m = _postcode(segment)
        if not m or (region == "PLAIN" and lx.STREET_RE.search(segment)):
            continue
        if region == "US":
            out["state"] = result(m.group()[:2], block, "strong", "State and ZIP code")
        city = (segment[:m.start()] + " " + segment[m.end():]).strip(" ,-") or (segments[i - 1] if i else None)
        break
    if not city and out["country"] and len(segments) > 1:
        city = segments[-1]
    if city and not re.search(r"\d", city) and len(city) < 40 and not (" " in city and lx.STREET_RE.search(city)):
        out["city"] = result(city, block, "moderate", "Position in the address")


# ---------------------------------------------------------------- people and companies

def _title_score(text: str) -> int:
    low = text.lower()
    return (2 if set(re.findall(r"[a-z]+", low)) & lx.TITLE_WORDS else 0) + (1 if any(p in low for p in lx.TITLE_PHRASES) else 0)


def _is_company_form(text: str) -> bool:
    return bool(lx.COMPANY_SUFFIX_RE.search(text) or lx.COMPANY_PREFIX_RE.search(text))


def _bare_name(text: str) -> str:
    return CREDENTIAL_RE.sub("", HONORIFIC_RE.sub("", text.strip()))


def _looks_like_name(text: str) -> bool:
    bare = _bare_name(text)
    if re.search(r"[\d@/:&+!?%]|,$|[^\W\d_]{4}\.$", bare) or len(bare) > 40:
        return False
    words = _words(bare)
    if not 2 <= len(words) <= 4 or {w.lower().strip(".") for w in words} & (lx.COMPANY_WORDS | lx.NOT_NAME_WORDS) or _is_company_form(bare):
        return False
    particles = {"de", "da", "van", "von", "der", "den", "la", "le", "del", "di", "bin", "al", "el", "dos", "ter"}
    return all(w[0].isupper() or w.lower() in particles for w in words)


def _name_matches_email(name: str, emails: list[str]) -> bool:
    parts = [p for p in map(squash, _words(_bare_name(name))) if len(p) > 1]
    for email in emails:
        local = squash(email.split("@")[0])
        if any(len(p) >= 3 and p in local for p in parts):
            return True
        if len(parts) >= 2 and local in {parts[0][0] + parts[-1][0], parts[0][0] + parts[-1]}:
            return True
    return False


def _domain_match(text: str, domains: list[str]) -> float:
    """0-1 similarity between a line and the web or email domain names."""
    words = [w for w in re.split(r"[\W_]+", lx.COMPANY_SUFFIX_RE.sub("", text).casefold()) if w]
    options = {"".join(words), "".join(w for w in words if w != "and"), "".join(w for w in words if w not in lx.COMPANY_WORDS)}
    best = 0.0
    for domain in domains:
        for option in options:
            if len(option) >= 4 and len(domain) >= 4 and (option in domain or domain in option):
                return 1.0
            best = max(best, SequenceMatcher(None, option, domain).ratio())
    return best


def _stacked(upper: Line, lower: Line) -> bool:
    """Printed as one block: close together, and lined up on the left, the right or the centre."""
    height = max(upper.height, lower.height)
    aligned = min(abs(upper.x0 - lower.x0), abs(upper.x1 - lower.x1), abs(upper.x0 + upper.x1 - lower.x0 - lower.x1) / 2) < 0.6 * height
    return upper.y0 < lower.y0 and -0.4 * height < lower.y0 - upper.y1 < 0.7 * height and aligned


def _join(upper: Line, lower: Line) -> Line:
    return Line(f"{upper.text} {lower.text}", min(upper.score, lower.score), min(upper.x0, lower.x0), upper.y0, max(upper.x1, lower.x1), lower.y1)


def _join_split_name(free, title_line, emails, domains):
    """A first name printed above a surname. Needs support from the email address or a job title right below."""
    words = [l for l in free if not l.used and re.fullmatch(r"[^\W\d_][^\W\d_'’-]+", l.text)]
    for upper in words:
        for lower in words:
            both = _join(upper, lower)
            if not _stacked(upper, lower) or min(upper.height, lower.height) < 0.6 * max(upper.height, lower.height) or not _looks_like_name(both.text):
                continue
            above_title = title_line and -0.4 * lower.height < title_line.y0 - lower.y1 < 1.5 * lower.height
            if _name_matches_email(both.text, emails) or (above_title and _domain_match(both.text, domains) < 0.75):
                return [both if l is upper else l for l in free if l is not lower]
    return free


def _company_lines(company, free, domains) -> list[Line]:
    """Company names are often stacked: RIVERSIDE above MEMORIAL HOSPITAL."""
    if _domain_match(company.text, domains) > 0.85 or not (company.text.isupper() and {w.lower() for w in _words(company.text)} & lx.COMPANY_WORDS):
        return [company]
    for other in free:
        if (other.used or other is company or not re.fullmatch(r"[^\W\d_ ]+(?: [^\W\d_ ]+){0,2}", other.text) or not other.text.isupper()
                or _title_score(other.text) or min(other.height, company.height) < 0.4 * max(other.height, company.height)):
            continue
        if _stacked(other, company):
            return [other, company]
        if " " not in company.text and _stacked(company, other):  # "COMPANY" above "NAME"
            return [company, other]
    return [company]


def _spell_from_domain(text, score, domains):
    """Logos are the hardest text to read. When the web address holds nearly the same word, use its spelling and say so."""
    word = squash(text)
    for domain in domains:
        if domain == "the" + word:
            return ("THE " if text.isupper() else "The ") + text, "strong", "Logo together with the web address"
        near = SequenceMatcher(None, word, domain).ratio()
        if " " not in text and score < 0.97 and word not in domain and near >= 0.75 and len(word) >= 5:
            name = f"the {domain[3:]}" if domain.startswith("the") and len(domain) > 6 else domain
            return name.upper() if text.isupper() else name.title(), "weak", f"Logo read as {text}, spelled as in the web address"
    return None


def extract_people(lines, out):
    free = [l for l in lines if not l.used and re.search(r"[^\W\d_]{2}", l.text) and not REGISTRATION_RE.search(l.text)]
    if not free:
        return
    emails = [e["value"] for e in out["emails"]]
    domains = {_domain_label(e.split("@")[1]) for e in emails}
    if out["website"]:
        domains.add(_domain_label(_host(out["website"]["value"])))
    domains = [d for d in domains if d and d not in lx.FREE_MAIL]
    tallest = max(l.height for l in free)

    # OCR sometimes loses the space in small print. Only undone where it reveals a job title ("SalesExecutive").
    for line in free:
        spaced = re.sub(r"(?<=[a-z]{2})(?=[A-Z][a-z]{2})", " ", line.text)
        if spaced != line.text and not _title_score(line.text) and _title_score(spaced):
            line.text = spaced

    # Department first: "Department of X" would otherwise look like a title or a company.
    for line in free:
        known = line.text.lower().strip(" .") in lx.DEPARTMENT_NAMES
        if known or (lx.DEPARTMENT_RE.search(line.text) and not _title_score(line.text)):
            out["department"] = result(line.text, line, "moderate" if known else "strong",
                                       "Known department name" if known else "Department wording")
            line.used = True
            break

    # "Jane Smith, Sales Director" on one line.
    title_line = None
    for line in free:
        m = re.match(r"^(.+?)\s*(?:,|\s[-–—]\s)\s*(.+)$", line.text)
        if not line.used and m and _looks_like_name(m[1]) and not _title_score(m[1]) and _title_score(m[2]):
            out["fullName"] = result(m[1].strip(), line, "strong", "Name followed by a job title")
            out["designation"] = result(m[2].strip(), line, "strong", "Job title wording")
            line.used = True
            break
    if not out["designation"]:
        options = [l for l in free if not l.used and _title_score(l.text) and len(l.text) <= 70
                   and not _is_company_form(l.text) and _domain_match(l.text, domains) < 0.8]
        if options:
            title_line = max(options, key=lambda l: _title_score(l.text))  # first one wins a tie
            out["designation"] = result(title_line.text, title_line, "strong", "Job title wording")
            title_line.used = True

    if not out["fullName"]:
        free = _join_split_name(free, title_line, emails, domains)

    # Score every remaining line as a person and as a company, then take the best pair.
    names, companies = [], []
    for line in (l for l in free if not l.used):
        size = line.height / tallest
        match = _domain_match(line.text, domains)
        if not out["fullName"] and _looks_like_name(line.text):
            score, why = 1.0 + size, "Capitalised like a person's name"
            if title_line and -0.3 * line.height < title_line.y0 - line.y1 < 1.5 * line.height:
                score, why = score + 1.5, "Printed directly above the job title"
            if _name_matches_email(line.text, emails):
                score, why = score + 3, "Matches the email address"
            if HONORIFIC_RE.match(line.text) or CREDENTIAL_RE.search(line.text):
                score += 1
            if match > 0.85:
                score -= 3
            names.append((score, line, why))
        words = {w.lower().strip(".") for w in _words(line.text)}
        score, why = 0.6 * size, "Prominent text"
        if words & lx.COMPANY_WORDS:
            score, why = score + 1.2, "Company wording"
        if _is_company_form(line.text):
            score, why = score + 3, "Legal company form"
        if match > 0.75:
            score, why = score + 3 * match, "Matches the web or email domain"
        elif match > 0.6:
            score += 1
        if line.text.isupper():
            score += 0.4
        if len(line.text) > 45 or len(words) > 6:
            score -= 1.5
        if re.search(r"\d", line.text) and match < 0.75:
            score -= 1.5
        companies.append((score, line, why))

    names.sort(key=lambda n: -n[0])
    companies.sort(key=lambda c: -c[0])
    name = names[0] if names else None
    if name and companies[0][1] is name[1] and companies[0][0] > name[0]:
        name = next((n for n in names if n[1] is not companies[0][1]), None)
    company = next((c for c in companies if not name or c[1] is not name[1]), None)
    if name:
        score, line, why = name
        out["fullName"] = result(line.text, line, "strong" if score >= 4 else "moderate" if score >= 3 else "weak", why)
        line.used = True
    if company and company[0] >= 1.0:
        score, line, why = company
        block = _company_lines(line, free, domains)
        text, certainty = " ".join(l.text for l in block), "strong" if score >= 3 else "moderate" if score >= 1.6 else "weak"
        text, certainty, why = _spell_from_domain(text, line.score, domains) or (text, certainty, why)
        out["company"] = result(text, block, certainty, why)
        for used in block:
            used.used = True
    # A joined name replaced its two lines, so mark those as used as well.
    for line in lines:
        if out["fullName"] and not line.used and line.text in out["fullName"]["value"].split(" "):
            line.used = True


def extract(raw_lines: list[dict], default_region: str = config.DEFAULT_PHONE_REGION) -> dict:
    """Contact fields for one side of a card."""
    lines = build_lines(raw_lines)
    out = {f: None for f in SCALARS} | {f: [] for f in LISTS}
    extract_links(lines, out)
    extract_phones(lines, out, default_region.split(","))
    extract_address(lines, out)
    extract_people(lines, out)
    out["additionalInfo"] = "\n".join(l.text for l in lines if not l.used and len(squash(l.text)) > 1
                                      and not re.fullmatch(r"[\d\s.,%]{1,7}", l.text))  # stray figures such as "7.5%"
    return out


# ---------------------------------------------------------------- double-sided cards

def _same(name, a, b):
    if name in {"website", "linkedin"}:
        return re.sub(r"^https?://|^www\.|/$", "", a.lower()).removeprefix("www.") == re.sub(r"^https?://|/$", "", b.lower()).removeprefix("www.")
    return squash(a) == squash(b)


def merge(front: dict, back: dict | None) -> dict:
    """One record from both sides. Real disagreements are reported for the user to settle."""
    sides = [("front", front)] + ([("back", back)] if back else [])
    fields, conflicts, extra = {}, [], []
    for name in SCALARS:
        found = [(side, data[name]) for side, data in sides if data[name]]
        fields[name] = {**found[0][1], "side": found[0][0]} if found else None
        if len(found) < 2:
            continue
        a, b = found[0][1], found[1][1]
        rank_a, rank_b = RANK[a["certainty"]], RANK[b["certainty"]]
        if _same(name, a["value"], b["value"]):
            if rank_b > rank_a:
                fields[name] = {**b, "side": "back"}
        elif min(rank_a, rank_b) == 0 and rank_a != rank_b:
            # A weak guess is not evidence of a conflict: keep the supported value and the other text as a note.
            if rank_b > rank_a:
                fields[name] = {**b, "side": "back"}
            extra.append(a["value"] if rank_b > rank_a else b["value"])
        else:
            conflicts.append({"field": name, "front": a["value"], "back": b["value"]})
    for name in LISTS:
        seen = {}
        for side, data in sides:
            for item in data[name]:
                key = item.get("e164") or squash(item["value"])
                if key not in seen:
                    seen[key] = {**item, "side": side}
                elif item.get("label") and not seen[key].get("label"):
                    seen[key]["label"] = item["label"]
        fields[name] = list(seen.values())
    notes = "\n".join([data["additionalInfo"] for _, data in sides] + extra)
    fields["additionalInfo"] = "\n".join(dict.fromkeys(filter(None, notes.splitlines())))
    return {"fields": fields, "conflicts": conflicts}
