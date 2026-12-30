"""Reads the pages with another engine: `tesseract`, `ppocr-tiny` or `ppocr-small`.

  python benchmark/ocr/read_other.py <engine> <folder of the pages> <part> <parts>
"""

import json
import resource
import subprocess
import sys
from pathlib import Path


def tesseract(picture: Path) -> str:
    command = ["tesseract", str(picture), "-", "--psm", "1", "-l", "por+eng+spa"]
    return subprocess.run(command, capture_output=True, text=True, check=False, env={"OMP_THREAD_LIMIT": "1"}).stdout


def ppocr(size: str):
    from rapidocr import ModelType, OCRVersion, RapidOCR

    options = {"EngineConfig.onnxruntime.intra_op_num_threads": 1, "EngineConfig.onnxruntime.inter_op_num_threads": 1,
               "Global.log_level": "error"}
    for part in ("Det", "Rec"):
        options |= {f"{part}.ocr_version": OCRVersion.PPOCRV6, f"{part}.model_type": getattr(ModelType, size.upper())}
    engine = RapidOCR(params=options)
    return lambda picture: "\n".join(engine(str(picture)).txts or ())


def used() -> tuple[float, float]:
    both = [resource.getrusage(who) for who in (resource.RUSAGE_SELF, resource.RUSAGE_CHILDREN)]
    return sum(one.ru_utime + one.ru_stime for one in both), max(one.ru_maxrss for one in both) / 1024


def main() -> None:
    engine, folder, part, parts = sys.argv[1], Path(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    read = tesseract if engine == "tesseract" else ppocr(engine.removeprefix("ppocr-"))
    for page in json.loads((folder / "pages.json").read_text(encoding="utf-8"))[part::parts]:
        start, _ = used()
        try:
            text = read(folder / page["file"])
        except Exception as error:  # A page that an engine cannot read is a page without text.
            print(f"{engine} failed on {page['id']}: {type(error).__name__}", file=sys.stderr)
            text = ""
        end, megabytes = used()
        print(json.dumps({"id": page["id"], "text": text, "seconds": end - start, "megabytes": megabytes}), flush=True)


if __name__ == "__main__":
    main()
