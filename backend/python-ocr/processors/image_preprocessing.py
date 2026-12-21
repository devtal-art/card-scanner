"""Quality checks and OCR preparation for business card photos."""
import io

import cv2
import numpy as np
from PIL import Image, ImageOps

import config

Image.MAX_IMAGE_PIXELS = config.MAX_IMAGE_PIXELS
WORK_SIDE = 1000      # analysis resolution
OCR_LONG_SIDE = 1600  # resolution handed to OCR


class ImageError(ValueError):
    """The upload is not an image we can use. The message is safe to show to users."""


def decode(data: bytes) -> np.ndarray:
    """Decode to BGR, honouring EXIF orientation."""
    try:
        with Image.open(io.BytesIO(data)) as img:
            if img.format not in {"JPEG", "PNG", "WEBP", "MPO"}:
                raise ImageError("Unsupported image format. Use JPEG, PNG or WebP.")
            if img.width * img.height > config.MAX_IMAGE_PIXELS:
                raise ImageError("The image has too many pixels.")
            img = ImageOps.exif_transpose(img).convert("RGB")
            return cv2.cvtColor(np.asarray(img), cv2.COLOR_RGB2BGR)
    except ImageError:
        raise
    except Exception as exc:
        raise ImageError("The image could not be read. It may be damaged.") from exc


def resize_long(img: np.ndarray, side: int, enlarge: bool = False) -> np.ndarray:
    scale = side / max(img.shape[:2])
    if scale >= 1 and not enlarge:
        return img
    return cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)


def _order(pts: np.ndarray) -> np.ndarray:
    s, d = pts.sum(1), np.diff(pts, axis=1).ravel()
    return np.float32([pts[s.argmin()], pts[d.argmin()], pts[s.argmax()], pts[d.argmax()]])


def find_card(img: np.ndarray) -> np.ndarray | None:
    """Corners of the card in full-resolution pixels, or None when not confidently found."""
    small = resize_long(img, WORK_SIDE)
    h, w = small.shape[:2]
    gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (5, 5), 0)
    edges = cv2.Canny(gray, 40, 120)
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    otsu = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)[1]
    best, best_area = None, 0.0
    for mask in (closed, otsu, 255 - otsu):
        contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:3]:
            hull = cv2.convexHull(contour)
            quad = cv2.approxPolyDP(hull, 0.03 * cv2.arcLength(hull, True), True)
            area = cv2.contourArea(quad)
            if len(quad) != 4 or not 0.2 * w * h < area < 0.95 * w * h or area <= best_area:
                continue
            pts = _order(quad.reshape(4, 2).astype(np.float32))
            sides = [np.linalg.norm(pts[i] - pts[(i + 1) % 4]) for i in range(4)]
            short, long = sorted((sides[0] + sides[2], sides[1] + sides[3]))
            if short < 1 or not 1.15 < long / short < 2.4:
                continue
            # A coloured panel printed on the card is also a rectangle. If there is detail outside
            # the shape, cutting to it could throw text away, so leave the photo alone.
            outside = np.full((h, w), 255, np.uint8)
            cv2.fillConvexPoly(outside, pts.astype(np.int32), 0)
            outside = cv2.erode(outside, np.ones((25, 25), np.uint8))
            if outside.any() and (edges[outside > 0] > 0).mean() > 0.01:
                continue
            best, best_area = pts, area
    return None if best is None else best * (img.shape[1] / w)


def _warp(img: np.ndarray, pts: np.ndarray) -> np.ndarray:
    w = int(max(np.linalg.norm(pts[0] - pts[1]), np.linalg.norm(pts[3] - pts[2])))
    h = int(max(np.linalg.norm(pts[0] - pts[3]), np.linalg.norm(pts[1] - pts[2])))
    m = cv2.getPerspectiveTransform(pts.astype(np.float32), np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
    return cv2.warpPerspective(img, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def assess_quality(img: np.ndarray, quad: np.ndarray | None = None) -> dict:
    """Measure the photo and return plain-language warnings. Warnings never block the user."""
    quad = find_card(img) if quad is None else quad
    card = resize_long(_warp(img, quad) if quad is not None else img, WORK_SIDE, enlarge=True)
    gray = cv2.cvtColor(card, cv2.COLOR_BGR2GRAY)
    m = max(8, int(0.03 * min(gray.shape)))
    inner = gray[m:-m, m:-m]
    highlights = float(np.percentile(inner, 99))
    spread = highlights - float(np.percentile(inner, 1))
    # Sharpness relative to the card's own contrast, so dim or pale cards are not called blurry.
    smooth = cv2.GaussianBlur(inner, (3, 3), 0)
    gradient = np.hypot(cv2.Sobel(smooth, cv2.CV_32F, 1, 0), cv2.Sobel(smooth, cv2.CV_32F, 0, 1))
    sharpness = float(np.percentile(gradient, 99.5) / max(spread, 12.0))
    brightness = float(inner.mean())
    h, w = img.shape[:2]
    warnings = []

    def warn(code, message):
        warnings.append({"code": code, "message": message})

    if spread < 25:
        warn("no_card", "No card is visible. Check the camera is pointing at the card.")
    elif sharpness < 1.3:
        warn("blurry", "The photo looks blurry. Hold still and let the camera focus.")
    if highlights < 90:
        warn("too_dark", "The photo is dark. Move to better light.")
    elif brightness > 250 and spread < 60:
        warn("too_bright", "The photo is washed out. Avoid direct light on the card.")
    if max(h, w) < 700 or min(h, w) < 350:
        warn("too_small", "The image is small, so fine print may be missed.")
    if quad is None and spread >= 25:
        # Text or artwork running into the frame edge usually means part of the card is missing.
        edges = cv2.Canny(gray, 60, 160)
        s = max(4, int(0.008 * max(gray.shape)))
        strips = (edges[2:s, :], edges[-s:-2, :], edges[:, 2:s], edges[:, -s:-2])
        if max(float((strip > 0).mean()) for strip in strips) > 0.03:
            warn("cropped", "Part of the card may be outside the photo.")
    return {"width": w, "height": h, "sharpness": round(sharpness, 2), "brightness": round(brightness, 1),
            "contrast": round(spread, 1), "cardOutlineFound": quad is not None, "warnings": warnings}


def prepare(img: np.ndarray, orientation=None) -> tuple[np.ndarray, dict]:
    """Build the OCR copy: perspective, rotation, size and contrast. The input is not modified."""
    steps = []
    quad = find_card(img)
    quality = assess_quality(img, quad)
    out = img
    if quad is not None:
        out = _warp(img, quad)
        steps.append("perspective")
    if orientation:
        angle, score = orientation(resize_long(out, WORK_SIDE))
        turn = {90: cv2.ROTATE_90_COUNTERCLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_CLOCKWISE}.get(angle)
        if turn is not None and score >= 0.6:
            out = cv2.rotate(out, turn)
            steps.append(f"rotate{angle}")
    longest = max(out.shape[:2])
    if longest > OCR_LONG_SIDE or longest < 1000:
        out = resize_long(out, OCR_LONG_SIDE if longest > OCR_LONG_SIDE else 1200, enlarge=True)
        steps.append("resize")
    if quality["contrast"] < 110:
        lab = cv2.cvtColor(out, cv2.COLOR_BGR2LAB)
        lum = lab[..., 0]
        lo, hi = np.percentile(lum, (1, 99))
        lum = np.clip((lum.astype(np.float32) - lo) * 255 / max(hi - lo, 1), 0, 255).astype(np.uint8)
        lab[..., 0] = cv2.createCLAHE(clipLimit=1.5, tileGridSize=(8, 8)).apply(lum)
        out = cv2.cvtColor(lab, cv2.COLOR_LAB2BGR)
        steps.append("contrast")
    return out, {"quality": quality, "steps": steps}


def encode_jpeg(img: np.ndarray, quality: int = 88) -> bytes:
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise ImageError("The processed image could not be saved.")
    return buf.tobytes()
