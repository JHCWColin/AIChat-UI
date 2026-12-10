const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const catalog = require("../agent-skills/catalog");
const { loadAgentSkill } = require("../main/agent-skills");
const { buildFixedAgentPrompt } = require("../renderer/agent-protocol");

test("the Agent catalog maps each short description to a bundled guide loaded on demand", async () => {
    const prompt = buildFixedAgentPrompt();
    const files = await fs.readdir(path.join(__dirname, "..", "agent-skills"));
    assert.deepEqual(files.filter(file => file.endsWith(".md")).map(file => file.slice(0, -3)).sort(), Object.keys(catalog).sort());
    for (const [name, description] of Object.entries(catalog)) {
        const loaded = await loadAgentSkill(name);
        assert.equal(loaded.success, true, name);
        assert.equal(loaded.name, name);
        assert.ok(loaded.content.trim().startsWith("#"), name);
        assert.ok(prompt.includes(`- ${name}: ${description}`), name);
        assert.ok(!prompt.includes(loaded.content.trim()), name);
    }
});

test("skill loading accepts only catalog IDs and cannot read arbitrary files", async () => {
    for (const name of [undefined, { toString: () => "docx" }, "toString", "../main/main", "docx.md", "C:\\foo", "fix-lint", "mcp-builder.md"]) {
        const result = await loadAgentSkill(name);
        assert.equal(result.success, false);
        assert.equal(result.content, undefined);
    }
});
