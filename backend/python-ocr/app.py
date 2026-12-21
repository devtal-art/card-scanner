"""CardCapture OCR microservice. Internal use only: the Node.js backend is its single client."""
import base64
import hmac
import logging
import threading
import time
from contextlib import asynccontextmanager

import config
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from processors import contact_extraction, image_preprocessing as imaging
from processors.card_reader import CardReader

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
log = logging.getLogger("cardcapture.ocr")
state: dict[str, CardReader] = {}
one_at_a_time = threading.Lock()  # an open photo needs the most memory, so only one is ever open


@asynccontextmanager
async def lifespan(_: FastAPI):
    state["reader"] = CardReader()
    log.info("Ready: %s", state["reader"].name)
    yield


app = FastAPI(title="CardCapture OCR", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def authorise(x_ocr_token: str = Header(default="")):
    if config.OCR_SERVICE_TOKEN and not hmac.compare_digest(x_ocr_token.encode(), config.OCR_SERVICE_TOKEN.encode()):
        raise HTTPException(401, "Invalid service token")


def load(upload: UploadFile):
    data = upload.file.read(config.MAX_IMAGE_BYTES + 1)
    if len(data) > config.MAX_IMAGE_BYTES:
        raise HTTPException(413, "The image is too large")
    try:
        return imaging.decode(data)
    except imaging.ImageError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/health")
def health():
    return {"status": "ok", "engine": state["reader"].name}


@app.post("/v1/quality", dependencies=[Depends(authorise)])
def quality(image: UploadFile = File(...)):
    with one_at_a_time:
        return imaging.assess_quality(load(image))


def process_side(upload: UploadFile, region: str) -> tuple[dict, dict]:
    reader = state["reader"]
    prepared, meta = imaging.prepare(load(upload), reader.orientation)
    lines, seconds = reader.read(prepared)
    side = {**meta, "width": prepared.shape[1], "height": prepared.shape[0], "lines": lines, "ocrSeconds": round(seconds, 2),
            "processedImage": base64.b64encode(imaging.encode_jpeg(prepared)).decode()}
    return side, contact_extraction.extract(lines, region)


@app.post("/v1/extract", dependencies=[Depends(authorise)])
def extract(front: UploadFile = File(...), back: UploadFile | None = File(default=None),
            region: str = Form(default=config.DEFAULT_PHONE_REGION, pattern=r"^[A-Z]{2}(,[A-Z]{2})*$")):
    with one_at_a_time:
        started = time.perf_counter()
        front_side, front_fields = process_side(front, region)
        back_side, back_fields = process_side(back, region) if back else (None, None)
        merged = contact_extraction.merge(front_fields, back_fields)
        seconds = round(time.perf_counter() - started, 2)
    log.info("Extracted %d side(s) in %.1fs", 2 if back else 1, seconds)  # never log card content
    return {"engine": state["reader"].name, "seconds": seconds, "sides": {"front": front_side, "back": back_side}, **merged}
