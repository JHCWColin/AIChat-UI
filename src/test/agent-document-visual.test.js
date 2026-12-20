const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { viewDocumentPage } = require("../main/agent-document-visual");

test("document images enforce source, workspace, file size, and page restrictions", async t => {
    const workspace = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "aiui-test-visual-"));
    t.after(() => fs.rm(workspace, { recursive: true, force: true }));
    await fs.writeFile(path.join(workspace, "unknown.bin"), "data");
    const attachment = { bytes: new Uint8Array(), name: "workbook.xlsx" };

    assert.match((await viewDocumentPage(workspace, { page: 0 })).error, /positive integer/);
    assert.match((await viewDocumentPage(workspace, { detail: "original" })).error, /detail/);
    assert.match((await viewDocumentPage(workspace, { path: "test.pdf", attachment_id: "abc" }, attachment)).error, /exactly one/);
    assert.match((await viewDocumentPage(workspace, { attachment_id: "abc" })).error, /original attachment is unavailable/);
    assert.match((await viewDocumentPage(workspace, { attachment_id: "abc" }, attachment)).error, /file is empty/);
    assert.match((await viewDocumentPage(workspace, { path: "../outside.pdf" })).error, /traversal/);
    assert.match((await viewDocumentPage(workspace, { path: "unknown.bin" })).error, /no visual renderer/);
    const large = path.join(workspace, "large.pdf");
    await fs.writeFile(large, "");
    await fs.truncate(large, 50 * 1024 * 1024 + 1);
    assert.match((await viewDocumentPage(workspace, { path: large })).error, /exceeds 50 MiB/);
});
