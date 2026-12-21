"""Runs PaddleOCR's PP-OCRv6 models directly with ONNX Runtime: card orientation, text detection and recognition.

This does the same steps as the paddleocr package, which needs about 1 GB of memory because of everything else it loads.
"""
import math
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime

import config

cv2.setNumThreads(1)
MEAN = np.float32([0.485, 0.456, 0.406])
STD = np.float32([0.229, 0.224, 0.225])
FIND_PIXELS = 800_000  # finding lines needs less detail than reading them, and this step uses the most memory
THRESHOLD, BOX_SCORE, UNCLIP = 0.3, 0.6, 1.5  # PaddleOCR's own defaults


def _session(name: str, keep_memory: bool = False) -> onnxruntime.InferenceSession:
    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = 1  # as fast as several for these small models, and lighter
    options.log_severity_level = 3
    # Give memory back after each card instead of keeping the largest amount ever needed.
    options.enable_cpu_mem_arena = keep_memory
    options.enable_mem_pattern = False
    return onnxruntime.InferenceSession(str(config.MODELS / f"{name}.onnx"), options, providers=["CPUExecutionProvider"])


def _run(session, tensor: np.ndarray) -> np.ndarray:
    return session.run(None, {session.get_inputs()[0].name: tensor})[0][0]


def _normalise(image: np.ndarray) -> np.ndarray:
    return ((image.astype(np.float32) / 255 - MEAN) / STD).transpose(2, 0, 1)[None]


def _corners(rect) -> np.ndarray:
    """Corners of a rotated rectangle: top left, top right, bottom right, bottom left."""
    left_a, left_b, right_a, right_b = sorted(cv2.boxPoints(rect), key=lambda p: p[0])
    top_left, bottom_left = (left_a, left_b) if left_b[1] > left_a[1] else (left_b, left_a)
    top_right, bottom_right = (right_a, right_b) if right_b[1] > right_a[1] else (right_b, right_a)
    return np.float32([top_left, top_right, bottom_right, bottom_left])


def _score(heat: np.ndarray, box: np.ndarray) -> float:
    x0, y0 = np.floor(box.min(0)).astype(int).clip(0)
    x1, y1 = np.ceil(box.max(0)).astype(int) + 1
    part = heat[y0:y1, x0:x1]
    mask = np.zeros(part.shape, np.uint8)
    cv2.fillPoly(mask, [(box - (x0, y0)).astype(np.int32)], 1)
    return cv2.mean(part, mask)[0]


def _reading_order(boxes: list[np.ndarray]) -> list[np.ndarray]:
    """Top to bottom, and left to right for boxes at almost the same height."""
    boxes = sorted(boxes, key=lambda b: (b[0][1], b[0][0]))
    for i in range(len(boxes) - 1):
        for j in range(i, -1, -1):
            if abs(int(boxes[j + 1][0][1]) - int(boxes[j][0][1])) >= 10 or boxes[j + 1][0][0] >= boxes[j][0][0]:
                break
            boxes[j], boxes[j + 1] = boxes[j + 1], boxes[j]
    return boxes


def _cut(image: np.ndarray, box: np.ndarray) -> np.ndarray:
    corners = _corners(cv2.minAreaRect(box.astype(np.int32)))
    side = lambda a, b: np.linalg.norm(corners[a] - corners[b])
    w, h = max(1, int(max(side(0, 1), side(2, 3)))), max(1, int(max(side(0, 3), side(1, 2))))
    matrix = cv2.getPerspectiveTransform(corners, np.float32([[0, 0], [w, 0], [w, h], [0, h]]))
    line = cv2.warpPerspective(image, matrix, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return np.rot90(line) if h / w >= 1.5 else line


class CardReader:
    """Not safe to use from two threads at once. The service reads one card at a time."""

    name = "PP-OCRv6 small"

    def __init__(self):
        self._orientation = _session("PP-LCNet_x1_0_doc_ori")
        self._detector = _session("PP-OCRv6_small_det")
        self._recogniser = _session("PP-OCRv6_small_rec", keep_memory=True)  # runs once per line on small pieces, so this is quicker and costs little
        letters = Path(__file__).with_name("letters.txt").read_text(encoding="utf-8").split("\n")
        self._letters = ["", *letters, " "]  # the first class means "no letter here"

    def orientation(self, image: np.ndarray) -> tuple[int, float]:
        """Angle the image is turned by (0/90/180/270) and the model's score."""
        h, w = image.shape[:2]
        scale = 256 / min(h, w)
        small = cv2.resize(image, (round(w * scale), round(h * scale)))
        top, left = (small.shape[0] - 224) // 2, (small.shape[1] - 224) // 2
        scores = _run(self._orientation, _normalise(small[top:top + 224, left:left + 224, ::-1]))
        return int(scores.argmax()) * 90, float(scores.max())

    def _find(self, image: np.ndarray) -> list[np.ndarray]:
        h, w = image.shape[:2]
        scale = min(1.0, math.sqrt(FIND_PIXELS / (w * h)))
        fit = lambda side: max(round(side * scale / 32) * 32, 32)
        heat = _run(self._detector, _normalise(cv2.resize(image, (fit(w), fit(h)))))[0]
        back = np.float32([w / heat.shape[1], h / heat.shape[0]])
        boxes = []
        contours, _ = cv2.findContours((heat > THRESHOLD).astype(np.uint8), cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours[:1000]:
            centre, (rw, rh), angle = rect = cv2.minAreaRect(contour)
            if min(rw, rh) < 3 or _score(heat, _corners(rect)) < BOX_SCORE:
                continue
            grow = 2 * rw * rh * UNCLIP / (2 * (rw + rh))  # the model marks the core of a line, so widen it to the whole letters
            box = _corners((centre, (rw + grow, rh + grow), angle)) * back
            boxes.append(np.round(box).clip(0, (w, h)).astype(int))
        return _reading_order(boxes)

    def _recognise(self, line: np.ndarray) -> tuple[str, float]:
        h, w = line.shape[:2]
        width = min(math.ceil(48 * w / h), 3200)
        tensor = np.zeros((1, 3, 48, max(width, 320)), np.float32)
        tensor[0, :, :, :width] = cv2.resize(line, (width, 48)).transpose(2, 0, 1).astype(np.float32) / 127.5 - 1
        output = _run(self._recogniser, tensor)
        best, scores = output.argmax(1), output.max(1)
        keep = (best != 0) & (best != np.concatenate(([-1], best[:-1])))
        return "".join(self._letters[i] for i in best[keep]), float(scores[keep].mean()) if keep.any() else 0.0

    def read(self, image: np.ndarray) -> tuple[list[dict], float]:
        """OCR a BGR image. Returns lines (text, box corners, recognition score) and seconds taken."""
        started = time.perf_counter()
        lines = []
        for box in self._find(image):
            text, score = self._recognise(_cut(image, box))
            if text.strip():
                lines.append({"text": text.strip(), "box": box.tolist(), "score": round(score, 4)})
        return lines, time.perf_counter() - started
