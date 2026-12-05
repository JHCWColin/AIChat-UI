const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveWorkspacePath } = require("./agent-tools");

async function resolveArtifact(workspacePath, inputPath) {
    if (typeof inputPath !== "string" || !inputPath.trim()) throw new Error("path is required");
    const { workspaceReal, targetPath } = await resolveWorkspacePath(workspacePath, inputPath);
    const stat = await fs.stat(targetPath);
    if (!stat.isFile()) throw new Error("artifact must be a regular file");
    const relativePath = path.relative(workspaceReal, targetPath).split(path.sep).join("/");
    const reference = createHash("sha256").update(workspaceReal).update("\0").update(relativePath).digest("hex");
    return { targetPath, relativePath, reference, size: stat.size };
}

async function describeAgentArtifact(workspacePath, args) {
    try {
        const artifact = await resolveArtifact(workspacePath, args?.path);
        return {
            success: true,
            path: artifact.relativePath,
            fileSize: artifact.size,
            reference: artifact.reference
        };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

async function revealAgentArtifact(workspacePath, args, showInFolder) {
    try {
        const artifact = await resolveArtifact(workspacePath, args?.path);
        if (artifact.reference !== args?.reference) {
            return { success: false, error: "artifact no longer matches the delivered workspace path" };
        }
        await showInFolder(artifact.targetPath);
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

module.exports = { describeAgentArtifact, revealAgentArtifact };
