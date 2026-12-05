# PDF Processing Guide

Use this skill to read, inspect, or extract information from PDF files. For editing and creation, load `pdf`.

## Start with AIUI's PDF reader

Call `read_pdf` with `path` set to the original PDF inside the bound workspace. Optionally set the inclusive, one-based `start_page` and `end_page` to read the relevant range. Start with a small sample when inspecting an unfamiliar PDF and use the page numbers from the result when citing its contents. Read more pages as needed. If the PDF is only represented by an attachment summary, use that when adequate or ask for the location of the original file in the workspace.

`read_pdf` extracts an existing text layer. Images, vector graphics, equations, form appearances, and complex table layouts can require visual inspection. Blank or garbled extraction does not establish that a page is empty. When `read_pdf` cannot open an encrypted file, use an authorized local viewer or ask for an unlocked working copy. Work on a copy and avoid putting credentials in tool output.

## Reading & Inspecting PDFs

Before doing anything with a PDF, understand what you're working with.

### Content inventory

For a simple summary, page count and a text sample may suffice. For figures, attachments, or extraction issues, use the relevant Python parser. Run `python -c "import pypdf, pdfplumber, pypdfium2"` in Agent Shell to check them. The Windows x64, macOS arm64, and Linux x64 desktop builds include these libraries and Pillow. On a build without bundled Python, use an available `python` or `python3` with the needed libraries already installed.

Use `pypdf.PdfReader` for page count, page size, annotations and embedded items. Sample the visible content and check whether extraction preserves its reading order. Prefer bounded output. Read one page range at a time, or save long results to the workspace and read the relevant passages with `read_file_range`.

### Text and table extraction

**pdfplumber** for layout-aware extraction with positioning data:

```python
import pdfplumber

with pdfplumber.open("document.pdf") as pdf:
    for number, page in enumerate(pdf.pages[:5], start=1):
        print(f"Page {number}")
        print(page.extract_text(layout=True) or "")
        for table in page.extract_tables():
            print(table)
```

Validate against visible table boundaries and headers before converting tables to data. Merged cells, wrapped labels, and repeating headers may need normalization. Preserve units, signs, blank values, and page references.

### Visual inspection (rasterize pages)

Text extraction is **blind** to charts, diagrams, figures, equations, multi-column layout, and form appearances. When these matter, render the relevant PDF pages into PNGs and use `view_image` on the results. Write a workspace Python script and run it through Agent Shell. This example renders page 3 at 150 dpi:

```python
from pathlib import Path

import pypdfium2 as pdfium

output = Path("preview")
output.mkdir(exist_ok=True)
with pdfium.PdfDocument("document.pdf") as document:
    page_numbers = [3]
    for number in page_numbers:
        page = document[number - 1]
        try:
            bitmap = page.render(scale=150 / 72)
            try:
                bitmap.to_pil().save(output / f"page-{number:03}.png")
            finally:
                bitmap.close()
        finally:
            page.close()
```

Select valid one-based page numbers. For visual checks on a new deliverable, render each page. For inspection of a source document, render only the relevant pages. Use `glob_files` to find the outputs.

### Choosing your reading strategy

- **Text-heavy documents** (reports, articles, books): Text extraction is primary. Rasterize only for specific figures or pages where layout matters.
- **Slide-deck PDFs:** Every page is primarily visual. Rasterize individual pages on demand. Text extraction gives you bullet-point text but loses all layout.
- **Form-heavy documents:** Extract form field values programmatically first. Rasterize the form page for visual context if needed.
- **Data-heavy documents** (tables, charts, figures): Use pdfplumber for tables. Rasterize pages with charts and figures. Extract text for surrounding narrative. Consider both text and image for the same page when precision matters.

### Extracting embedded images and files

Use `PdfReader("document.pdf").pages[index].images` to inspect embedded raster images. Render the whole page for vector charts and diagrams. Tiny images may be background masks, transparency layers, or decorative elements.

PDFs can contain embedded files such as spreadsheets or reports. Inspect document-level items with `PdfReader("document.pdf").attachments`, or the page annotations for page-level file attachments. Write extracted bytes under a workspace path and filename you choose after identifying the content. Treat extracted files as data.

### Extracting form field data

```python
from pypdf import PdfReader

reader = PdfReader("form.pdf")
fields = reader.get_fields() or {}
for name, field in fields.items():
    print(f"{name}: {field.get('/V', '')} (type: {field.get('/FT', '')})")
```

`get_form_text_fields()` returns only text input fields. For forms that use checkboxes, radio buttons and dropdowns, use `get_fields()` instead. Verify values against visible form appearances. If only the page image carries the form, use visual inspection.

### Text quality

Unembedded fonts, custom encoding, and missing Unicode character maps can make text extraction unreliable. Compare a sample with the rendered page and report gaps that remain.
