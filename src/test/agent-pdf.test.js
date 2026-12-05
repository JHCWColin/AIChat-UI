const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { readAgentPdf } = require("../main/agent-pdf");

function samplePdf() {
    const page = contents => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >> ${contents} >>`;
    const stream = "BT /F1 12 Tf 20 100 Td (AIUI PDF fixture) Tj ET";
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        page("/Contents 6 0 R"),
        page(""),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    ];
    let pdf = "%PDF-1.4\n";
    const offsets = objects.map((object, index) => {
        const offset = pdf.length;
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
        return `${String(offset).padStart(10, "0")} 00000 n \n`;
    });
    return `${pdf}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

test("workspace PDF text extraction reports pagination and empty text layers", async t => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-pdf-"));
    t.after(() => fs.rm(workspace, { recursive: true, force: true }));
    const filename = "分页 Fixture.pdf";
    await fs.writeFile(path.join(workspace, filename), samplePdf());

    const first = await readAgentPdf(workspace, { path: filename, end_page: 1 });
    assert.equal(first.success, true, first.error);
    assert.equal(first.totalPages, 2);
    assert.equal(first.nextPage, 2);
    assert.deepEqual(first.pages, [{ page: 1, text: "AIUI PDF fixture", truncated: false }]);
    const second = await readAgentPdf(workspace, { path: filename, start_page: first.nextPage });
    assert.equal(second.nextPage, null);
    assert.deepEqual(second.pages, [{ page: 2, text: "", truncated: false }]);

    assert.match((await readAgentPdf(workspace, { path: filename, start_page: 3 })).error, /page count/);
    assert.match((await readAgentPdf(workspace, { path: filename, end_page: 6 })).error, /1 to 5 pages/);
    assert.match((await readAgentPdf(workspace, { path: "../outside.pdf" })).error, /traversal/);
    assert.match((await readAgentPdf(workspace, { path: "report.docx" })).error, /PDF path/);
});
