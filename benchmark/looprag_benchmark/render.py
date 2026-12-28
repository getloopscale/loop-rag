"""Writes a document as the kind of file it would be in a company."""

import html
import io
import random
import zipfile
from pathlib import Path

import docx
import reportlab
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table

from .world import Document

FONT = str(Path(reportlab.__file__).parent / "fonts" / "Vera.ttf")
pdfmetrics.registerFont(TTFont("Vera", FONT))
EXTENSIONS = {"md": "md", "html": "html", "docx": "docx", "pdf": "pdf", "scan": "pdf"}


def heading(block) -> tuple[int, str]:
    """The level of a heading and its text, or 0 for a paragraph."""
    marks = len(block) - len(block.lstrip("#"))
    return marks, block[marks:].strip() if marks else block


def as_markdown(document: Document) -> bytes:
    parts = []
    for block in document.blocks:
        if isinstance(block, str):
            parts.append(block)
        else:
            header, *rows = block
            parts.append("\n".join(f"| {' | '.join(row)} |" for row in (header, ["---"] * len(header), *rows)))
    return ("\n\n".join(parts) + "\n").encode()


def as_html(document: Document) -> bytes:
    body = []
    for block in document.blocks:
        level, text = heading(block)
        tag = f"h{level}" if level else "p"
        body.append(f"<{tag}>{html.escape(text)}</{tag}>")
    head = f'<head><meta charset="utf-8"><title>{html.escape(document.title)}</title></head>'
    return "\n".join(["<!doctype html>", f"<html>{head}", "<body>", *body, "</body></html>", ""]).encode()


def as_docx(document: Document) -> bytes:
    word = docx.Document()
    for block in document.blocks:
        if isinstance(block, str):
            level, text = heading(block)
            word.add_heading(text, level) if level else word.add_paragraph(text)
        else:
            table = word.add_table(len(block), len(block[0]), style="Table Grid")
            for row, values in zip(table.rows, block, strict=True):
                for cell, value in zip(row.cells, values, strict=True):
                    cell.text = value
    written = io.BytesIO()
    word.save(written)
    # The library writes the time of the run in each entry, and the same facts must give the same file.
    fixed = io.BytesIO()
    with zipfile.ZipFile(written) as source, zipfile.ZipFile(fixed, "w", zipfile.ZIP_DEFLATED) as target:
        for name in source.namelist():
            target.writestr(zipfile.ZipInfo(name, (2025, 1, 1, 0, 0, 0)), source.read(name), zipfile.ZIP_DEFLATED)
    return fixed.getvalue()


def as_pdf(document: Document) -> bytes:
    written = io.BytesIO()
    text_style = ParagraphStyle("text", fontName="Vera", fontSize=10, leading=15)
    title_style = ParagraphStyle("title", parent=text_style, fontSize=16, leading=24)
    parts = []
    for block in document.blocks:
        if isinstance(block, str):
            level, text = heading(block)
            parts.append(Paragraph(html.escape(text), title_style if level else text_style))
        else:
            everywhere = (0, 0), (-1, -1)
            parts.append(Table(block, style=[("FONT", *everywhere, "Vera", 9), ("GRID", *everywhere, 0.5, "black")]))
        parts.append(Spacer(0, 10))
    SimpleDocTemplate(written, pagesize=A4, title=document.title, invariant=1).build(parts)
    return written.getvalue()


def wrap(text: str, font, width: int) -> list[str]:
    lines = [""]
    for word in text.split():
        longer = f"{lines[-1]} {word}".strip()
        if font.getlength(longer) <= width:
            lines[-1] = longer
        else:
            lines.append(word)
    return lines


def as_scan(document: Document) -> bytes:
    """A page of an office scanner at 150 dpi: a little crooked, soft and dirty, with no text layer."""
    seeded = random.Random(document.id)
    page = Image.new("L", (1240, 1754), 250)
    draw, y = ImageDraw.Draw(page), 150
    for block in document.blocks:
        level, text = heading(block)
        font = ImageFont.truetype(FONT, 34 if level else 25)
        for line in wrap(text, font, 980):
            draw.text((130, y), line, font=font, fill=35)
            y += 50 if level else 39
        y += 26
    page = page.rotate(seeded.uniform(-0.9, 0.9), Image.Resampling.BICUBIC, fillcolor=250)
    page = page.filter(ImageFilter.GaussianBlur(0.7))
    pixels = page.load()
    for _ in range(2500):
        pixels[seeded.randrange(1240), seeded.randrange(1754)] = seeded.randrange(60, 200)
    picture = io.BytesIO()
    page.save(picture, "JPEG", quality=60)
    picture.seek(0)
    written = io.BytesIO()
    sheet = canvas.Canvas(written, pagesize=A4, invariant=1)
    sheet.drawImage(ImageReader(picture), 0, 0, *A4)
    sheet.save()
    return written.getvalue()


WRITERS = {"md": as_markdown, "html": as_html, "docx": as_docx, "pdf": as_pdf, "scan": as_scan}


def render(document: Document) -> tuple[str, bytes]:
    """The name of the file and its bytes."""
    return f"{document.id}.{EXTENSIONS[document.format]}", WRITERS[document.format](document)
