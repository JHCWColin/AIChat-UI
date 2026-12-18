# DOCX creation, editing, and analysis

A `.docx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new document | `python-docx` — see the example below |
| **Edit** an existing document | Open a copy with `python-docx`; edit OOXML directly for features the library cannot preserve or express |
| **Read** content | Use attachment text for prose, `view_document_page` for page images, and `python-docx` for document structure |

## Working in AIUI

Use the original binary in the bound workspace for editing. The extracted attachment text is useful for reading, but does not contain the formatting or relationships needed to edit the document. If AIUI only received the extracted text, ask for the location of the original file in the workspace. Write a script with `write_file`, run it with `run_shell`, and inspect rendered images with `view_image`. Use the actual shell and working directory reported by AIUI, keep intermediate and finished files inside the workspace, and save edits as a new file unless the user requests an overwrite.

Run `python -c "import docx"` in Agent Shell to check the available interpreter. The Windows x64, macOS arm64, and Linux x64 desktop builds include `python-docx` (import name `docx`). On a build without bundled Python, use an available `python` or `python3` with the library already installed. Use the same interpreter to run the script.

## Creating a document

Use real heading, table and list styles. Set page size, margins, typography, spacing, and keep-with-next explicitly when they affect the result. For a new document, the complete minimal Python workflow is:

```python
from docx import Document

document = Document()
document.add_heading("Quarterly summary", level=0)
document.add_heading("Results", level=1)
document.add_paragraph("Write the user's actual content here.")
document.add_paragraph("First action", style="List Bullet")
table = document.add_table(rows=1, cols=2)
table.style = "Light Shading Accent 1"
table.rows[0].cells[0].text = "Metric"
table.rows[0].cells[1].text = "Value"
document.save("report.docx")
```

### Page layout and structure

- Set the section's page dimensions and margins. For landscape, set the orientation and make sure the configured page is wider than it is tall.
- For fixed table widths, set column and cell widths consistently. The column widths should sum to the intended table width.
- Use separate paragraphs and native list styles so the document remains editable. Set heading levels, consistent spacing, and keep-with-next. Use actual heading styles for a table of contents.
- Use paragraph borders for rules and tab stops with leaders for aligned entries. Check the rendering when using unusual fonts, shading, or page breaks.

## Editing existing documents

- Inspect the original and identify the exact text, styles, tables, section breaks and other parts involved before applying changes. Enumerate paragraphs in tables, headers and footers when relevant. `Document.paragraphs` covers body paragraphs only and does not directly expose text inside revision markup.
- Use `run.text` for a substitution fully contained in an ordinary text run. Assigning `paragraph.text` replaces runs and their formatting. Word splits text across many `<w:r>` runs (revision ids, spell-check markers), so a phrase you can see in the document often doesn't exist as a contiguous string in the XML. Match across the relevant runs and retain each run's formatting. Be aware that assigning `run.text` removes non-text children in that run.
- Legacy `.doc` files must be converted first. If available, use Word or `soffice --headless --convert-to docx --outdir "converted" "original.doc"`. If working from `.dotx`, create a document from the template in Word or LibreOffice and verify it opens as `.docx`. Renaming the extension alone does not change the package's internal type.
- If a library round trip would alter unsupported features, change only the required OOXML parts. For an XML-only change, enumerate/archive with `zipfile` and write a fresh output ZIP from the original entries, replacing just the target parts. Keep `[Content_Types].xml`, relationships, namespaces, and unaffected parts intact. Do not extract arbitrary archive paths to disk. Preserve XML namespace prefixes when round-tripping OOXML and avoid reformatting the XML.

**Tracked changes:** when redlining, wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, and `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. Use distinct revision IDs and keep run properties. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means “merge this paragraph into the next.” Compare document content with changes shown and accepted, including list numbering and paragraph breaks. Ordinary text replacement is not a tracked change.

**Comments:** recent `python-docx` supports `document.add_comment(runs=[run], text="Comment", author="Author", initials="A")` for a body text run. Check that the method exists and that the target run is the actual anchor. Existing comments and revisions may need a dedicated Office application or careful OOXML editing to preserve all related parts.

## Verify the output

Reopen the generated file with the same library, or inspect it with `python -m zipfile -t "report.docx"` and a second Office parser when available. Check the requested text, tables, images, and styles. If LibreOffice is available, create a separate workspace preview directory and export a PDF:

```text
soffice --headless --convert-to pdf --outdir "preview" "report.docx"
```

Use the `pypdfium2` recipe in `pdf-reading` to render the exported PDF to page images and inspect them with `view_image`. Check wrapping, clipping, tables spilling past margins, isolated headings, headers and footers, and whether all language glyphs render. LibreOffice may substitute local fonts. If no Office renderer is available, report the structural and content checks you actually performed. Use `deliver_file` with the workspace-relative path of the verified `.docx`.

Microsoft Word's PDF export is another way to render the file. On Windows, if a separate Word automation session is available, open the workspace copy read-only with macros disabled, call `ExportAsFixedFormat` with PDF format `17`, then close the document without saving and quit that session. Check the workspace PDF before relying on the export.
