# PPTX creation, editing, and analysis

Use this skill for PowerPoint decks and templates. Choose the approach by task:

| Task | Approach |
|---|---|
| **Create** a new deck | `python-pptx` for an editable deck |
| **Read** slides | Use `view_document_page` for complete slide images, attachment text for a quick read, and `python-pptx` on the source for structures and notes |
| **Edit** existing slides | Open a copy with `python-pptx` when it supports the required features. Use Office or a targeted OOXML edit when round-trip fidelity matters. |
| **Render and verify** | PowerPoint to PNG, or an Office renderer to PDF followed by `pypdfium2` to page images. |

## Working in AIUI

Use the original binary in the bound workspace for editing and layout analysis. The extracted attachment text does not retain presentation geometry, masters or relationships. Write a script with `write_file` and run it with `run_shell`. Save changes to a separate output unless the user requests an overwrite. After verifying the final file, call `deliver_file` with its workspace-relative path.

Run `python -c "import pptx"` in Agent Shell. The Windows x64, macOS arm64, and Linux x64 desktop builds include `python-pptx` (import name `pptx`). On a build without bundled Python, use an available `python` or `python3` with the library already installed. Use the same interpreter to run the script.

## Creating a deck

Minimal editable PowerPoint with python-pptx:

```python
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Inches, Pt

deck = Presentation()
deck.slide_width = Inches(13.333)
deck.slide_height = Inches(7.5)
slide = deck.slides.add_slide(deck.slide_layouts[0])
title = slide.shapes.title
title.left, title.top = Inches(0.8), Inches(2.3)
title.width, title.height = Inches(11.7), Inches(1.0)
title.text = "Quarterly review"
subtitle = slide.placeholders[1]
subtitle.left, subtitle.top = Inches(0.8), Inches(3.6)
subtitle.width, subtitle.height = Inches(11.7), Inches(0.8)
subtitle.text = "Replace with the user's actual content."
subtitle.text_frame.paragraphs[0].font.size = Pt(22)
subtitle.text_frame.paragraphs[0].font.color.rgb = RGBColor.from_string("404952")
deck.save("deck.pptx")

checked = Presentation("deck.pptx")
assert len(checked.slides) == 1
assert checked.slides[0].shapes.title.text == "Quarterly review"
```

Set explicit slide dimensions. Use real text, tables and charts when editability matters. Add separate paragraphs and preserve their formatting. For recurring layouts, use the appropriate slide layouts and placeholders. Check the rendered crop when fitting images to a fixed rectangle. Keep charts editable and use clear labels, scales and units.

## Editing existing decks and templates

Pick layouts first. Render slide thumbnails to see how sections, placeholders and recurring elements work, and extract the relevant slide text in the same order. Preserve masters, layouts, graphic assets, speaker notes and document properties unless the requested change affects them. If a library cannot load `.potx` directly, create a `.pptx` copy from the template in PowerPoint or LibreOffice. A new extension does not change the package content type. Convert legacy `.ppt` to `.pptx` in a separate output directory with LibreOffice or PowerPoint if available.

- **If you use `python-pptx`**, its public `add_slide(layout)` creates a slide from a layout. It does not duplicate an arbitrary slide with all of its relationships. `text_frame.text = "..."` collapses formatted runs. Edit the appropriate `run.text` instead for in-place substitutions, and keep the logic to match across runs when a phrase is split. Check groups, tables and speaker notes as applicable.
- **Do all structural work — add, delete, reorder — before editing any slide's content.** Reuse appropriate layouts. Avoid blindly copying slide XML: an added slide also needs a relationship, an entry in the presentation's slide ID list and the correct content type. Any duplicated charts, notes, images and other references must point to the intended parts. When editing XML, preserve namespace prefixes and copy unrelated archive members unchanged into a new output. Do not extract arbitrary archive paths to disk.
- **Template slots ≠ source items.** If the template shows 4 team members and you have 3, delete the 4th member's entire group (image + text boxes), not just its text — then check for orphaned visuals in QA.
- One `<a:p>` per list item — never concatenate items into a single paragraph. Copy the sibling `<a:pPr>` to preserve spacing. Let bullets inherit from the layout. Add real bullets where needed, never a literal `•` in the text.
- Text with leading or trailing spaces needs `xml:space="preserve"` on its `<a:t>`.

## Deck content and flow

- **One message per slide.** A deck goes theme by theme, message by message.
- **A common structure is the pyramid:** the main message up front, an executive summary that previews the sections, the sections themselves, then a conclusion, usually with next steps that act on the findings.
- **Match the structure to the size of the deck.** A short deck might not need an introduction and a conclusion; a long deck might need dividers between topics.
- **Build toward what the deck is for:** a decision, consensus, a celebration, resolving a disagreement, or opening a discussion.
- **Build for how it will be used.** A live deck gets narration and possibly discussion; a pre-read has to carry the whole narrative itself. An executive audience in a live meeting needs few words and highly visual slides. Detailed, word-heavy slides are sometimes right for subject-matter experts or for a deck read offline. Analytical reports lean on charts and tables.
- **Size a live deck to the talk:** about 1.5 to 2 minutes per slide, with time left for questions if there will be any.

## Design ideas

- **Pick a bold, content-informed color palette.** The palette should feel designed for this topic.
- **Dominance over equality:** one color should dominate, with 1–2 supporting tones and one sharp accent. Never give all colors equal weight.
- **Commit to a visual motif.** Pick one distinctive element that supports the subject and repeat it across the deck.
- Choose layouts that fit the message: two columns with supporting imagery, a grid of comparable items, a half-bleed image, large stat callouts, comparison columns, or an annotated timeline. Avoid decorative filler.
- Keep title, body and caption sizes distinct. Start around **36–44 pt** for titles, **20–24 pt** for section headers, **14–16 pt** for body, and **10–12 pt** for captions, then adapt to screen size and viewing distance. Preserve existing template sizes when editing.
- As a starting point keep **0.5 in** margins and **0.3–0.5 in** between content blocks. Check overflow at slide edges, and allow extra width if the target font may be substituted by the renderer. Use fonts available on the target Office installation and with glyph coverage for the language.
- Keep title position, typography and spacing consistent across slides of the same type. Read paragraphs and lists left-aligned where appropriate. Fix overflow by editing the copy, enlarging the container or splitting the slide before reducing text below the readable size.

## Content, file, and visual QA

Extract or reopen the deck to confirm slide order, titles, content, tables, and notes. Check for leftover placeholders (`lorem ipsum`, `TODO`, and template labels), missing links and wrong data. With `python-pptx` the following quick check lists top-level shape text; recurse into groups and read `shape.table` separately if they are relevant:

```python
from pptx import Presentation

for index, slide in enumerate(Presentation("deck.pptx").slides, start=1):
    print(f"Slide {index}")
    for shape in slide.shapes:
        if shape.has_text_frame:
            print(shape.text)
```

Check the OOXML archive with `python -m zipfile -t "deck.pptx"`, reopen it with a presentation parser, and check with PowerPoint when available. ZIP checks alone only validate the container; PowerPoint may still reject broken chart parts, relationships or orphaned animations. For additions or copies, compare slide count and master/layout relationships against the original.

Create `preview` and export a PDF if LibreOffice is available:

```text
soffice --headless --convert-to pdf --outdir "preview" "deck.pptx"
```

Use the `pypdfium2` recipe in `pdf-reading` to render the PDF page images. Find the actual output names with `glob_files`, then inspect each slide image with `view_image`. Check for overflowing or truncated text, overlap, misalignment, low contrast, excessive wrapping, missing art and lingering placeholders. Use a fresh preview directory or verify timestamps on a second render so earlier images cannot pass for the latest deck. If an Office renderer is unavailable, report the checks you actually performed.

PowerPoint can export slide PNGs directly. On Windows, if a separate PowerPoint automation session is available, open the workspace deck read-only with macros disabled and use `Presentation.Export(previewFolder, "PNG")`. Exported slide names can be localized. Find the actual image names, then close the deck and quit that session.
