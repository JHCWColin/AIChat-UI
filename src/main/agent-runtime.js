const { statSync } = require("node:fs");
const path = require("node:path");

const COMMANDS = {
    python: "AIUI_PYTHON",
    ffmpeg: "AIUI_FFMPEG",
    ffprobe: "AIUI_FFPROBE"
};
const runtimeTargets = new Set(["win32-x64", "darwin-arm64", "linux-x64"]);

function runtimeExecutablePaths(root, platform = process.platform) {
    const suffix = platform === "win32" ? ".exe" : "";
    return {
        python: platform === "win32" ? path.join(root, "python", "python.exe") : path.join(root, "python", "bin", "python3"),
        ffmpeg: path.join(root, "ffmpeg", "bin", "ffmpeg" + suffix),
        ffprobe: path.join(root, "ffmpeg", "bin", "ffprobe" + suffix)
    };
}

function resolveAgentRuntime({
    platform = process.platform,
    arch = process.arch,
    resourcesPath = process.resourcesPath,
    projectRoot = path.join(__dirname, "..", "..")
} = {}) {
    const target = `${platform}-${arch}`;
    if (!runtimeTargets.has(target)) return {};

    const roots = [];
    if (resourcesPath) roots.push(path.join(resourcesPath, "agent-runtime"));
    roots.push(path.join(projectRoot, ".agent-runtime", target));

    for (const root of roots) {
        const executables = {};
        for (const [name, executable] of Object.entries(runtimeExecutablePaths(root, platform))) {
            try {
                if (statSync(executable).isFile()) executables[name] = executable;
            } catch (_) { /* Builds without the bundled runtime use the system commands. */ }
        }
        if (Object.keys(executables).length) return executables;
    }
    return {};
}

function normalizeWindowsPath(directory) {
    return path.win32.normalize(directory.trim().replace(/^"(.*)"$/, "$1"))
        .replace(/[\\/]+$/, "").toLowerCase();
}

function buildAgentShellEnvironment(runtime = resolveAgentRuntime(), inherited = process.env, platform = process.platform) {
    const bundled = Object.entries(COMMANDS).filter(([name]) => runtime[name]);
    if (!bundled.length) return inherited;

    const env = { ...inherited };
    const windows = platform === "win32";
    const normalize = windows ? normalizeWindowsPath : directory => path.posix.normalize(directory);
    // Node uses the first PATH key in lexical order when Windows receives duplicates.
    const pathKeys = windows ? Object.keys(env).filter(key => key.toUpperCase() === "PATH").sort() : ["PATH"];
    const inheritedPath = env[pathKeys[0]];
    for (const key of pathKeys) delete env[key];

    const directories = new Map();
    for (const [name, envKey] of bundled) {
        if (windows) {
            for (const key of Object.keys(env)) {
                if (key.toUpperCase() === envKey) delete env[key];
            }
        }
        env[envKey] = runtime[name];
        const directory = path.dirname(runtime[name]);
        directories.set(normalize(directory), directory);
    }
    const separator = windows ? ";" : ":";
    const previousDirectories = typeof inheritedPath === "string" ? inheritedPath.split(separator) : [];
    env.PATH = [...directories.values(),
        ...previousDirectories.filter(directory => !directories.has(normalize(directory)))].join(separator);
    if (!windows) env.AIUI_AGENT_RUNTIME_PATH = [...directories.values()].join(separator);
    return env;
}

function agentPosixShellArgs(command) {
    if (!process.env.AIUI_AGENT_RUNTIME_PATH) return ["-lc", command];
    // A login profile may replace PATH. Preserve the prepared environment for packaged commands.
    return ["-c", command];
}

function describeAgentRuntime(runtime = resolveAgentRuntime()) {
    const commands = Object.keys(COMMANDS).filter(name => runtime[name]);
    if (!commands.length) return "";
    const unicode = runtime.python ? " Run python -X utf8 when printing Unicode text." : "";
    return `Bundled Agent Shell commands: ${commands.join(", ")}. Use these command names directly.${unicode}`;
}

module.exports = { runtimeExecutablePaths, resolveAgentRuntime, buildAgentShellEnvironment, agentPosixShellArgs, describeAgentRuntime };
