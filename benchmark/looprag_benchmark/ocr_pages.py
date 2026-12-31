"""Real pages to measure OCR with (#538).

  python -m looprag_benchmark.ocr_pages development|reserved <folder>

Everything is downloaded, and never stored in this repository. The license of a set does not prove the
rights over each page, and some pages have names of people, so no page and no text of one may be printed.

- MDPBench (Apache 2.0): 40 documents in each of three languages, each with a digital page and three photos.
- DharmaOCR-Benchmark (CDLA-Permissive-2.0): a third of its pages in Brazilian Portuguese.
- olmOCR-Bench (ODC-BY-1.0): old scans in English. Its reference is some sentences of each page.
- Photos of scikit-image with no words, to count what an engine invents.

`reserved` is for the final number of a change. A document is in one half with all its pictures.
"""

import hashlib
import html
import json
import re
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HUB = "https://huggingface.co/datasets"
MDPBENCH = f"{HUB}/Delores-Lin/MDPBench/resolve/b17f061400103313fd92094395b82e0bf9fcf386"
DHARMA = f"{HUB}/dharma-ai/DharmaOCR-Benchmark/resolve/250acc42d4020b86e813efc94e7e706214d71bd2/data"
OLMOCR = f"{HUB}/allenai/olmOCR-bench/resolve/54a96a6fb6a2bd3b297e59869491db4d3625b711/bench_data"
PHOTOS = "https://raw.githubusercontent.com/scikit-image/scikit-image/v0.25.2/skimage/data"
WITHOUT_WORDS = ("brick.png", "camera.png", "cell.png", "chelsea.png", "coffee.png", "grass.png", "gravel.png",
                 "horse.png", "hubble_deep_field.jpg", "ihc.png", "moon.png", "retina.jpg")
DHARMA_FILES = (0, 3, 6, 9)
PICTURE = re.compile(r"(pt|es|en)_([a-z]+_\d+)(.*)\.\w+$", re.IGNORECASE)


def half_of(document: str) -> str:
    return "reserved" if hashlib.sha256(document.encode()).digest()[0] % 2 else "development"


def fetch(url: str) -> bytes:
    with urllib.request.urlopen(urllib.parse.quote(url, safe=":/"), timeout=600) as source:
        return source.read()


def text_of(block: dict) -> str:
    if block.get("html"):
        return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", block["html"])).split())
    return block.get("text") or block.get("latex") or ""


def reference_of(blocks: list[dict]) -> tuple[list[str], str]:
    """The text of a page in its order, and the rest: page numbers, formulas and what the set ignores."""
    def asked(block: dict) -> bool:
        is_text = bool(block.get("html") or (block.get("text") and not block.get("latex")))
        return is_text and block.get("order") is not None and not block.get("ignore")

    main = sorted((block for block in blocks if asked(block)), key=lambda block: float(block["order"]))
    rest = [block for block in blocks if not asked(block)]
    return [text_of(block) for block in main if text_of(block)], " ".join(filter(None, map(text_of, rest)))


def beside(blocks: list[dict]) -> list[tuple[str, str]]:
    """The texts of each two blocks of prose that stand side by side: the columns of a page."""
    prose = []
    for block in blocks:
        text = text_of(block)
        if block.get("poly") and block.get("order") is not None and not block.get("html") and len(text.split()) >= 15:
            across, down = block["poly"][::2], block["poly"][1::2]
            prose.append((min(across), max(across), min(down), max(down), text))
    return [(left[4], right[4]) for left in prose for right in prose if left[1] <= right[0] + 5
            and min(left[3], right[3]) - max(left[2], right[2]) > 0.3 * min(left[3] - left[2], right[3] - right[2])]


def mdpbench(half: str, folder: Path) -> list[dict]:
    pages = []
    for entry in json.loads(fetch(f"{MDPBENCH}/MDPBench_public.json")):
        name = entry["page_info"]["image_path"]
        match = PICTURE.match(name)
        if match is None or half_of(f"mdp-{match[1]}-{match[2]}") != half:
            continue
        blocks, aside = reference_of(entry["layout_dets"])
        kind = "digital" if not match[3] else "photo of a screen" if "screen" in match[3] else "photo of paper"
        pages.append({"id": f"mdp-{Path(name).stem}", "language": match[1].lower(), "kind": kind, "blocks": blocks,
                      "aside": aside, "beside": beside(entry["layout_dets"]), "file": name.replace(" ", "-"),
                      "source": f"MDPBench_img_public/{name}"})

    def store(page: dict) -> None:
        (folder / page["file"]).write_bytes(fetch(f"{MDPBENCH}/{page.pop('source')}"))

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(store, pages))
    return pages


def dharma(half: str, folder: Path) -> list[dict]:
    import pyarrow.parquet as parquet

    pages = []
    for number in DHARMA_FILES:
        target = folder / "dharma.parquet"
        target.write_bytes(fetch(f"{DHARMA}/test-{number:05}-of-00012.parquet"))
        for group in parquet.ParquetFile(target).iter_batches(16, columns=["id", "image", "assistant"]):
            for row in group.to_pylist():
                if half_of(f"dharma-{row['id']}") != half:
                    continue
                parts = json.loads(row["assistant"])
                name = f"dharma-{row['id']}.png"
                (folder / name).write_bytes(row["image"]["bytes"])
                pages.append({"id": f"dharma-{row['id']}", "language": "pt", "kind": "scan", "file": name,
                              "blocks": [str(parts.get("text") or "")],
                              "aside": " ".join(str(value) for key, value in parts.items() if key != "text")})
        target.unlink()
    return pages


def old_scans(half: str, folder: Path) -> list[dict]:
    import pypdfium2

    sentences: dict[str, list[str]] = {}
    for line in fetch(f"{OLMOCR}/old_scans.jsonl").decode().splitlines():
        test = json.loads(line)
        if test["type"] == "present" and half_of(f"olm-{test['pdf']}") == half:
            sentences.setdefault(test["pdf"], []).append(test["text"])
    pages = []
    for pdf, blocks in sorted(sentences.items()):
        name = f"olm-{Path(pdf).stem}.png"
        with pypdfium2.PdfDocument(fetch(f"{OLMOCR}/pdfs/{pdf}")) as document:
            document[0].render(scale=200 / 72).to_pil().save(folder / name)
        pages.append({"id": Path(name).stem, "language": "en", "kind": "old scan", "file": name, "blocks": blocks,
                      "aside": "", "ordered": False})
    return pages


def without_words(half: str, folder: Path) -> list[dict]:
    pages = []
    for name in WITHOUT_WORDS:
        if half_of(name) == half:
            (folder / name).write_bytes(fetch(f"{PHOTOS}/{name}"))
            pages.append({"id": Path(name).stem, "language": "none", "kind": "no words", "file": name, "blocks": [],
                          "aside": ""})
    return pages


def main() -> None:
    half, folder = sys.argv[1], Path(sys.argv[2])
    if half not in ("development", "reserved"):
        raise SystemExit("the half is development or reserved")
    folder.mkdir(parents=True, exist_ok=True)
    pages = [page for part in (without_words, old_scans, mdpbench, dharma) for page in part(half, folder)]
    (folder / "pages.json").write_text(json.dumps(pages, ensure_ascii=False), encoding="utf-8")
    print(f"{len(pages)} pages of the {half} half")


if __name__ == "__main__":
    main()
