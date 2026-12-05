const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { describeAgentArtifact, revealAgentArtifact } = require("../main/agent-artifacts");

test("Agent artifact references reveal existing regular files only in the original workspace", async t => {
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-agent-artifacts-"));
    t.after(() => fs.rm(sandbox, { recursive: true, force: true }));
    const workspace = path.join(sandbox, "workspace");
    const otherWorkspace = path.join(sandbox, "other");
    const filename = "交付 方案.docx";
    const artifactPath = path.join(workspace, filename);
    await fs.mkdir(workspace);
    await fs.mkdir(otherWorkspace);
    await fs.writeFile(artifactPath, "test");
    await fs.writeFile(path.join(otherWorkspace, filename), "other");

    const resolvedPath = await fs.realpath(artifactPath);
    const artifact = await describeAgentArtifact(workspace, { path: resolvedPath });
    assert.equal(artifact.success, true);
    assert.equal(artifact.path, filename);
    assert.equal(artifact.fileSize, 4);
    assert.equal((await describeAgentArtifact(workspace, { path: filename })).reference, artifact.reference);

    const revealed = [];
    const show = target => revealed.push(target);
    assert.deepEqual(await revealAgentArtifact(workspace, artifact, show), { success: true });
    assert.deepEqual(revealed, [resolvedPath]);
    assert.equal((await revealAgentArtifact(otherWorkspace, artifact, show)).success, false);
    assert.equal((await revealAgentArtifact(workspace, { ...artifact, reference: "" }, show)).success, false);

    await fs.rm(artifactPath);
    assert.equal((await revealAgentArtifact(workspace, artifact, show)).success, false);
    await fs.mkdir(artifactPath);
    assert.equal((await revealAgentArtifact(workspace, artifact, show)).success, false);
    assert.equal(revealed.length, 1);
});

test("Agent artifact delivery rejects traversal, directories and links outside the workspace", async t => {
    const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-agent-artifacts-"));
    t.after(() => fs.rm(sandbox, { recursive: true, force: true }));
    const workspace = path.join(sandbox, "workspace");
    const otherWorkspace = path.join(sandbox, "other");
    await fs.mkdir(workspace);
    await fs.mkdir(otherWorkspace);
    await fs.writeFile(path.join(otherWorkspace, "output.pdf"), "test");
    await fs.symlink(otherWorkspace, path.join(workspace, "export"), process.platform === "win32" ? "junction" : "dir");

    for (const inputPath of [
        "../other/output.pdf",
        path.join(otherWorkspace, "output.pdf"),
        "export/output.pdf",
        ".",
        ""
    ]) {
        assert.equal((await describeAgentArtifact(workspace, { path: inputPath })).success, false, inputPath);
    }
});
