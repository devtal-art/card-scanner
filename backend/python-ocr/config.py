"""Service configuration. Everything comes from environment variables or the project's root .env."""
import os
from pathlib import Path

from dotenv import load_dotenv

HERE = Path(__file__).resolve().parent
load_dotenv(HERE.parent.parent / ".env")


def _get(name: str, default: str) -> str:
    return (os.getenv(name) or default).strip()


MODELS = HERE / ".models"
OCR_SERVICE_TOKEN = _get("OCR_SERVICE_TOKEN", "")
DEFAULT_PHONE_REGION = _get("DEFAULT_PHONE_REGION", "GB,IN").upper()
MAX_IMAGE_BYTES = int(_get("MAX_IMAGE_MB", "8")) * 1024 * 1024
MAX_IMAGE_PIXELS = 25_000_000  # keeps memory use low; the app sends photos of up to 2400 pixels a side
