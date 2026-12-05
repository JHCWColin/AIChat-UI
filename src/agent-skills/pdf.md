# PDF Processing Guide

Use this skill for creating or modifying PDFs, including page assembly, forms, and watermarks. For detailed reading and inspection, load `pdf-reading`.

## Working in AIUI

Use the original PDF in the bound workspace. AIUI's `read_pdf` can read the text layer and give page references. For other operations, write a script with `write_file`, run it with `run_shell`, and inspect generated images with `view_image`. Save modified files separately from the original unless the user requests an overwrite. After verification, call `deliver_file` with the workspace-relative path for the final PDF.

Run `python -c "import pypdf, reportlab, pypdfium2"` in Agent Shell. The Windows x64, macOS arm64, and Linux x64 desktop builds include these libraries. On a build without bundled Python, use an available `python` or `python3` with the needed libraries already installed. Use the same interpreter to run the script.

## Python Libraries

### pypdf — Basic Operations

#### Merge PDFs

```python
from pypdf import PdfWriter

writer = PdfWriter()
for pdf_file in ["doc1.pdf", "doc2.pdf", "doc3.pdf"]:
    writer.append(pdf_file)
with open("merged.pdf", "wb") as output:
    writer.write(output)
```

#### Split PDF

```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("input.pdf")
for i, page in enumerate(reader.pages, start=1):
    writer = PdfWriter()
    writer.add_page(page)
    with open(f"page_{i}.pdf", "wb") as output:
        writer.write(output)
```

Reopen outputs to verify the page count, order, and any required outlines or form fields. A user-facing page number is one-based. Python page indices are zero-based. For an editable copy with existing metadata, attachments or annotations, clone the source and verify those objects instead of rebuilding from only its pages.

#### Rotate Pages

```python
from pypdf import PdfWriter

writer = PdfWriter(clone_from="input.pdf")
writer.pages[0].rotate(90)  # Rotate 90 degrees clockwise
writer.write("rotated.pdf")
```

#### Add Watermark

```python
from pypdf import PdfReader, PdfWriter

watermark = PdfReader("watermark.pdf").pages[0]
writer = PdfWriter(clone_from="document.pdf")
for page in writer.pages:
    page.merge_page(watermark)
writer.write("watermarked.pdf")
```

Check the watermark against each page size and rotation. Use a translated/scaled `Transformation` with `merge_transformed_page` where page geometry differs. A white overlay does not redact the underlying text. When asked to redact, use a dedicated redaction API, then verify by extraction as well as rendering.

### ReportLab — Create PDFs

For single-page positioned graphics, use `reportlab.pdfgen.canvas.Canvas`. For flowing, multi-page documents, use Platypus:

```python
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

doc = SimpleDocTemplate("report.pdf", pagesize=letter)
styles = getSampleStyleSheet()
story = [
    Paragraph("Report Title", styles["Title"]),
    Spacer(1, 12),
    Paragraph("This is the body of the report.", styles["Normal"]),
    PageBreak(),
    Paragraph("Page 2", styles["Heading1"]),
    Paragraph("Content for page 2", styles["Normal"]),
]
doc.build(story)
```

Escape raw user-provided text before passing it to `Paragraph`, which interprets markup. Use `<sub>` and `<super>` markup for subscripts and superscripts when the font lacks Unicode versions. Choose an installed or user-supplied font with all required glyphs and embed it when the font permits embedding. Ensure the implementation handles shaping or direction when required. Verify the language with actual rendered pages and text extraction.

## Fill PDF Forms

Determine which kind of form you have. For an AcroForm, read the actual field names first with `PdfReader("form.pdf").get_fields()` and verify each type and allowed value. For merge collisions, identify fields with the same full name before assembly. Preserve the whole AcroForm tree by cloning the file.

```python
from pypdf import PdfReader, PdfWriter

original = PdfReader("form.pdf")
fields = original.get_fields() or {}
values = {"full_name": "Example Name"}  # Replace with fields and values verified for the input.
assert values.keys() <= fields.keys()

writer = PdfWriter(clone_from="form.pdf")
writer.update_page_form_field_values(None, values, auto_regenerate=False)
writer.write("filled.pdf")
filled_fields = PdfReader("filled.pdf").get_fields() or {}
assert filled_fields["full_name"].get("/V") == "Example Name"
```

For checkboxes and radios, use the exact PDF appearance state, including its leading slash. Reopen and visually verify the result, including long values and field marks. For a form with no interactive fields, align overlay text against a rendered page and check the output visually. XFA, signatures, and complex forms may require their native application. Editing an existing signed PDF can invalidate its signature.

## Working with encrypted inputs

Use a password only with the user's authorization and keep it out of commands and logs. When protection of an output is requested, set the intended encryption explicitly and reopen the result with the authorized password. A generic rewrite or merge can invalidate the original encryption or signatures.

## Verify the result

Check syntax, page count, ordering, orientation, forms, outlines and text with an independent reader where feasible. Use the `pypdfium2` recipe in `pdf-reading` to render a fresh preview set and inspect the images with `view_image`. For a newly designed PDF, check every page for clipping, wrapping, glyphs, readable content and unexpected blank pages. Report the checks that ran.
