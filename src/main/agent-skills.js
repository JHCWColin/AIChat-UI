const fs = require("node:fs/promises");
const path = require("node:path");
const catalog = require("../agent-skills/catalog");

async function loadAgentSkill(name) {
    const id = typeof name === "string" ? name.trim() : "";
    if (!Object.hasOwn(catalog, id)) {
        return { success: false, error: "Unknown skill. Use an exact name from the Agent Skills catalog." };
    }
    try {
        const content = await fs.readFile(path.join(__dirname, "..", "agent-skills", `${id}.md`), "utf8");
        if (content.trim()) return { success: true, name: id, content };
    } catch (error) {
        if (error.code !== "ENOENT") console.warn(`[AgentSkills] ${id}: ${error.message}`);
    }
    return { success: false, name: id, error: "This bundled skill could not be loaded." };
}

module.exports = { loadAgentSkill };
