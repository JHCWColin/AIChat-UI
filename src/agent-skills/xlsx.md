# XLSX creation, editing, and analysis

Use this skill when a spreadsheet or tabular file is the primary input or output.

| Task | Approach |
|---|---|
| **Create** or **edit** with formulas/formatting | `openpyxl` — see gotchas below |
| **Create** a new workbook with charts or explicit formula caches | `XlsxWriter` |
| **Bulk data** in or out | `openpyxl` read-only or write-only mode to keep memory use low |
| **Quick look** at a sheet | AIUI's extracted attachment text if available, or an `openpyxl` read-only pass with cell coordinates |
| **Inspect** charts, images, or page layout | Use `view_document_page` and select the print page |
| **Read** a model (formulas *and* values) | two `load_workbook` passes — see gotchas |
| **Read or write** delimited text | Python's `csv` module with `newline=""`, the appropriate encoding, and `delimiter="\t"` for TSV |

## Working in AIUI

Use the original binary in the bound workspace to edit an existing workbook. AIUI's attachment extraction is sufficient for some reading tasks, but does not retain every formula, style or workbook relationship. Write a script with `write_file`, run it with `run_shell`, and save changes to a separate output path unless the user requests an overwrite. Use `deliver_file` with the workspace-relative path after verifying the file.

Run `python -c "import openpyxl, xlsxwriter"` in Agent Shell. The Windows x64, macOS arm64, and Linux x64 desktop builds include both libraries. On a build without bundled Python, use an available `python` or `python3` with the required library already installed. Use the same interpreter to run the script. Recalculating formulas still requires a spreadsheet application such as Excel or LibreOffice.

## Requirements for every output

- **Professional font** (Arial, Times New Roman) throughout, unless the user says otherwise. Check glyph coverage for the user's language.
- **Zero formula errors.** Fix errors introduced by your work. If you think an error predates you, prove it: load the *original* with `data_only=True` and look at that cell. An error you introduced looks exactly like one you inherited.
- **Use formulas, never hardcoded results.** Write `sheet['B10'] = '=SUM(B2:B9)'`, not the Python-computed total. The sheet must recalculate when its inputs change.
- **Follow the user's spec literally.** Exact tab names, exact column headers, and the formula they spelled out. A redesign that computes something else fails, however elegant.
- **Document every assumption and hardcoded number** where the reader will see it — a cell comment, or an adjacent cell at a table's end. Cite a real source when one exists. When the number came from the user, say so plainly.
- **A workbook *you create* for someone to fill in** needs a short legend naming which cells to edit, and one example row of realistic values showing the expected format. Never add such a row to a file you were asked to edit.
- **Editing an existing file: match its conventions exactly.** They override every guideline here. Find its designated input cells first — a distinct font color, fill, or shading marks them — and preserve existing formulas except where the edit specifically changes them.

## Create and verify

```python
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill

book = Workbook()
sheet = book.active
sheet.title = "Summary"
sheet.append(["Item", "Amount"])
sheet.append(["First", 10])
sheet.append(["Second", 15])
sheet.append(["Total", "=SUM(B2:B3)"])
for cell in sheet[1]:
    cell.font = Font(name="Arial", bold=True, color="FFFFFF")
    cell.fill = PatternFill("solid", fgColor="234056")
sheet.freeze_panes = "A2"
sheet.column_dimensions["A"].width = 24
sheet.column_dimensions["B"].width = 14
for address in ["B2", "B3", "B4"]:
    sheet[address].number_format = "#,##0.00"
book.save("output.xlsx")

check = load_workbook("output.xlsx", read_only=True)
assert check["Summary"]["B4"].value == "=SUM(B2:B3)"
check.close()
```

## Recalculate when the file contains formulas

openpyxl writes formulas as strings with **no cached values**. Until you recalculate, every newly written formula cell reads back as `None` to a reader that uses cached values, including `load_workbook(data_only=True)` and many previewers.

If installed and compatible with the workbook, LibreOffice can compute and save formula caches. Create a separate `recalc` directory in the workspace, then run:

```text
soffice --headless --convert-to "xlsx:Calc MS Excel 2007 XML" --outdir "recalc" "output.xlsx"
```

Confirm `recalc/output.xlsx` was actually created. Use a fresh output folder so a stale workbook cannot pass verification, and verify the formulas, tabs, styles and computed values in the recalculated copy before using it as the deliverable. To check caches and locate errors, open it twice:

```python
from openpyxl import load_workbook

with_formulas = load_workbook("recalc/output.xlsx", read_only=True)
with_values = load_workbook("recalc/output.xlsx", read_only=True, data_only=True)
try:
    errors = [
        f"{sheet.title}!{cell.coordinate}: {cell.value}"
        for sheet in with_values.worksheets
        for row in sheet.iter_rows()
        for cell in row
        if cell.data_type == "e"
    ]
    assert not errors, errors
    assert with_formulas["Summary"]["B4"].data_type == "f"
    assert with_values["Summary"]["B4"].value == 25
finally:
    with_formulas.close()
    with_values.close()
```

Write 2–3 formulas first and check they pull the values you expect, before building out a grid. An off-by-one range or a reference to the wrong row yields an error-free file with wrong numbers. Test representative inputs and edge cases directly. A formula returning an empty string can legitimately look blank in a cache read.

Check for cross-file links, macros, advanced charts, signatures, and Excel-only formulas before round-tripping an existing workbook. LibreOffice may rewrite or drop workbook features. Retain the original and use the workbook's native application to recalculate when fidelity requires it. On Windows, if a separate Excel automation session is available, use `Workbooks.Open(path, 0, true)` to open the workspace copy read-only without updating external links. Disable macros before opening. Use `CalculateFull()` and `SaveCopyAs(outputPath)` to save a fresh copy, then close the workbook without saving and quit that session. Reopen the copy with `openpyxl` to check formulas and caches as shown above.

If you cannot calculate caches locally, keep the formulas, verify their intended logic where possible, and tell the user which checks need Excel or LibreOffice. XlsxWriter can write a supplied cached result for a *new* workbook, but supply it only if you have independently computed the value and preserve the actual formula.

## Choosing formulas that survive verification

- **Prefer Excel-2007-era functions** — `SUMIFS`, `INDEX`, `MATCH`, `IFERROR`, `SUMPRODUCT` — which need no prefix.
- Modern functions may require an `_xlfn.` prefix in the saved XML. Test the intended formula in the target spreadsheet application. If dynamic arrays or target-specific formulas matter, verify the whole spill range in that application. For broad compatibility, use `INDEX`/`MATCH` for lookups, and sort, filter, and de-duplicate static source data before writing cells when that fits the request.

## openpyxl gotchas

- **Reading a model takes two loads.** `data_only=True` yields cached values with the formulas gone; the default yields formula strings with no values. One pass cannot give you both.
- **`data_only=True` is destructive if you save.** That workbook has no formulas left, so saving replaces every one with a literal — permanently.
- **Merged cells: write the top-left anchor only.** Every other cell in the range is a `MergedCell` whose `.value` is read-only.
- **`.xlsm` loses its macros unless you pass `keep_vba=True`** to `load_workbook`. This preserves the VBA package, without guaranteeing preservation of every advanced Office feature or signature. Never run embedded macros to inspect a workbook.
- **A sheet name containing a space must be quoted** in a cross-sheet reference: `='Assumptions Inputs'!$B$5`.
- For CSV and TSV, inspect the delimiter, quoting, encoding, date conventions and leading zeros before conversion. Preserve imported strings as data when they are not intended as formulas. Those text formats do not store multiple worksheets, formatting, or formulas as workbook objects.

## Financial models

Unless the user says otherwise, or the existing file already does something else.

**Color:** blue text (`0,0,255`) for hardcoded inputs and scenario levers · black for formulas · green (`0,128,0`) for links to another sheet · red (`255,0,0`) for links to another file · yellow fill (`255,255,0`) for key assumptions and cells the user should fill in.

**Numbers:** currency `$#,##0`, with the unit named in the header (`Revenue ($mm)`) · zeros render as `-`, including in percentages (`$#,##0;($#,##0);-`) · negatives in parentheses · percentages `0.0%`, **stored as fractions** (`0.15` renders `15.0%`; storing `15` renders `1500.0%`) · valuation multiples `0.0x` · years as text (`"2024"`, never `2,024`).

**Structure:** every assumption in its own labeled cell, referenced by the formulas that use it (`=B5*(1+$B$6)`, never `=B5*1.05`) · formulas consistent across every projection period, since a lone edited cell mid-row is the commonest silent error · guard denominators that can be zero.
