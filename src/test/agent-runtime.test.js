const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { runtimeExecutablePaths, resolveAgentRuntime, buildAgentShellEnvironment, describeAgentRuntime } = require("../main/agent-runtime");

const pathsFor = root => ({
    python: path.join(root, "python", "python.exe"),
    ffmpeg: path.join(root, "ffmpeg", "bin", "ffmpeg.exe"),
    ffprobe: path.join(root, "ffmpeg", "bin", "ffprobe.exe")
});

async function makeFixture(executables) {
    for (const file of Object.values(executables)) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, "");
    }
}

test("resolves packaged runtime before the source fallback and skips unsupported targets", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-runtime-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const options = { platform: "win32", arch: "x64", resourcesPath: path.join(root, "app resources"), projectRoot: root };
    const development = pathsFor(path.join(root, ".agent-runtime", "win32-x64"));
    const bundled = pathsFor(path.join(options.resourcesPath, "agent-runtime"));

    assert.deepEqual(resolveAgentRuntime(options), {});
    await makeFixture(development);
    assert.deepEqual(resolveAgentRuntime(options), development);
    await makeFixture(bundled);
    assert.deepEqual(resolveAgentRuntime(options), bundled);
    assert.deepEqual(resolveAgentRuntime({ ...options, arch: "arm64" }), {});
    assert.deepEqual(resolveAgentRuntime({ ...options, platform: "darwin", arch: "x64" }), {});
});

test("resolves Linux x64 and macOS arm64 resources instead of system command paths", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-runtime-posix-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    for (const [platform, arch] of [["linux", "x64"], ["darwin", "arm64"]]) {
        const resourcesPath = path.join(root, platform);
        const runtime = runtimeExecutablePaths(path.join(resourcesPath, "agent-runtime"), platform);
        await makeFixture(runtime);
        assert.deepEqual(resolveAgentRuntime({ platform, arch, resourcesPath, projectRoot: root }), runtime);
    }
    const runtime = { python: "/opt/AIUI App/python/bin/python3", ffmpeg: "/opt/AIUI App/ffmpeg/bin/ffmpeg",
        ffprobe: "/opt/AIUI App/ffmpeg/bin/ffprobe" };
    const inherited = { PATH: "/usr/bin:/bin" };
    if (process.platform !== "win32") {
        const configured = buildAgentShellEnvironment(runtime, inherited, "linux");
        assert.equal(configured.PATH, "/opt/AIUI App/python/bin:/opt/AIUI App/ffmpeg/bin:/usr/bin:/bin");
        assert.equal(configured.AIUI_PYTHON, runtime.python);
    }
    assert.equal(inherited.PATH, "/usr/bin:/bin");
});

test("packages only regular executable paths and preserves the inherited shell when none exist", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-runtime-fallback-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const options = { platform: "win32", arch: "x64", resourcesPath: path.join(root, "resources"), projectRoot: root };
    const executables = pathsFor(path.join(options.resourcesPath, "agent-runtime"));
    await fs.mkdir(executables.python, { recursive: true });
    const inherited = Object.freeze({ Path: "C:\\Windows", PYTHONPATH: "original" });
    assert.deepEqual(resolveAgentRuntime(options), {});
    assert.equal(buildAgentShellEnvironment(resolveAgentRuntime(options), inherited), inherited);
    assert.equal(describeAgentRuntime(resolveAgentRuntime(options)), "");

    await makeFixture({ ffmpeg: executables.ffmpeg });
    const detected = resolveAgentRuntime(options);
    assert.deepEqual(detected, { ffmpeg: executables.ffmpeg });
    assert.equal(buildAgentShellEnvironment(detected, inherited, "win32").AIUI_PYTHON, undefined);
});

test("the Agent shell prefers its bundled tools without changing the inherited PATH", () => {
    const root = path.resolve("Program Files", "AIUI", "agent-runtime");
    const runtime = pathsFor(root);
    const pythonDir = path.dirname(runtime.python);
    const ffmpegDir = path.dirname(runtime.ffmpeg);
    const inherited = Object.freeze({
        Path: [`"${ffmpegDir.toUpperCase()}"`, "C:\\Python", pythonDir + path.sep, "C:\\Windows"].join(";"),
        path: "ignored duplicate",
        AiUi_Python: "stale",
        PYTHONHOME: "inherited",
        Other: "value"
    });

    const env = buildAgentShellEnvironment(runtime, inherited, "win32");
    assert.deepEqual(env.PATH.split(";"), [pythonDir, ffmpegDir, "C:\\Python", "C:\\Windows"]);
    assert.equal(env.Path, undefined);
    assert.equal(env.path, undefined);
    assert.equal(env.AiUi_Python, undefined);
    assert.equal(env.AIUI_PYTHON, runtime.python);
    assert.equal(env.AIUI_FFMPEG, runtime.ffmpeg);
    assert.equal(env.AIUI_FFPROBE, runtime.ffprobe);
    assert.equal(env.PYTHONHOME, "inherited");
    assert.equal(env.Other, "value");
    assert.equal(inherited.AiUi_Python, "stale");
    assert.equal(describeAgentRuntime(runtime), "Bundled Agent Shell commands: python, ffmpeg, ffprobe. Use these command names directly. Run python -X utf8 when printing Unicode text.");
});
