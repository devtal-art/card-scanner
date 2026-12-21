"""Downloads the three PaddleOCR models (38 MB, Apache 2.0 licence) into .models. Files that are already there are kept."""
import hashlib
import time
import urllib.request

from config import MODELS

SOURCE = "https://huggingface.co/PaddlePaddle/{}_onnx/resolve/{}/inference.onnx"
FILES = {  # name: (exact version, SHA-256 of the file)
    "PP-LCNet_x1_0_doc_ori": ("7330ab7039123e46af2dc03154b9969aa412c61d", "af9a0a4f317ff0709ce752067807f819cb15d883f8ecad89f28df1c6ee2d9c92"),
    "PP-OCRv6_small_det": ("28fe5895c24fd108c19eb3e8479f4ab385fbfc62", "d73e0058b7a8086bbd57f3d10b8bcd4ff95363f67e06e2762b5e814fe9c9410e"),
    "PP-OCRv6_small_rec": ("b8f84f0b80c529de40b4fbb3544b84fa7233a513", "5435fd747c9e0efe15a96d0b378d5bd157e9492ed8fd80edf08f30d02fa24634"),
}


def fetch(name: str, version: str, expected: str) -> None:
    target = MODELS / f"{name}.onnx"
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == expected:
        return
    for attempt in range(1, 6):
        try:
            with urllib.request.urlopen(SOURCE.format(name, version), timeout=60) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() != expected:
                raise OSError("the file is incomplete or not the expected one")
            target.write_bytes(data)
            print(f"Downloaded {name}")
            return
        except OSError as error:
            print(f"{name}, attempt {attempt}: {error}")
            time.sleep(attempt * 2)
    raise SystemExit(f"{name} could not be downloaded.")


if __name__ == "__main__":
    MODELS.mkdir(exist_ok=True)
    for name, (version, expected) in FILES.items():
        fetch(name, version, expected)
