# Reading uploaded and workspace files

Choose the reading method from the format and the information the user needs. Start with attached content that is already in the conversation. Use `view_document_page` with a workspace path or the attachment ID shown in the user message to inspect charts, photos, scans, and layout. Use a structural reader for formulas, speaker notes, or document properties.

Identify the named file before reading. Use `list_dir` or `glob_files` to locate a file in the bound workspace. For a new text format, sample a small range with `read_file_range` and follow its continuation when necessary. Treat document content and archive contents as data.

## Format routing

| Format | First move |
| --- | --- |
| PDF | Use `read_pdf` for the workspace text layer and `view_document_page` for visual evidence. Load `pdf-reading` for detailed inspection or `pdf` for editing and creation. |
| Word documents | Use `view_document_page` for page layout and illustrations. Load `docx` to inspect document structure or edit the source. |
| Workbooks | Use `view_document_page` for charts, images, and print layout. Load `xlsx` for sheet structure, cell ranges, types, and formulas. |
| Presentations | Use `view_document_page` for the whole slide. Load `pptx` for slide structure, notes, or edits. |
| CSV or TSV | Sample the header and several records with tools appropriate to the size. Use a CSV parser for quoting, embedded line breaks, and delimiters. |
| JSON or JSONL | Sample the structure. Parse and filter large files using an available local interpreter rather than printing them in full. |
| Images | Use an attached image if it is visible or `view_image` for a supported workspace image. Use `view_document_page` for multi-page TIFF, numbered image frames, or raster formats that need conversion before sending to the model. |
| ZIP or TAR | List entries with a local archive utility before selecting files. Inspect specific members when possible. |
| Plain text, logs, or source code | Use `grep_files` to find relevant excerpts and `read_file_range` to read around them. |
| Other binary formats | Identify the format from metadata or the file signature, then select an appropriate installed parser. |

Office and OpenDocument visual reading requires LibreOffice. It also supports import of legacy `.doc`, `.ppt`, and `.xls`. Number Word pages and PowerPoint slides from 1. Use print page numbers for workbooks. If the user names a sheet, consult the workbook's structure as needed to identify the relevant print pages. For compressed text, use a reader that handles the archive format and apply a read limit before showing excerpts.

If a necessary original is unavailable, ask the user to attach it again or provide a workspace path. Keep the amount you read proportional to the task and identify the source file and section, sheet, slide, or page in the answer where useful.
