"use strict";

const { spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { createReadStream, createWriteStream } = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const repository = path.resolve(__dirname, "..");
const runtimeRoot = path.join(repository, ".agent-runtime");
const output = path.join(runtimeRoot, "win32-x64");
const cache = path.join(runtimeRoot, "cache");
const requirements = path.join(__dirname, "agent-runtime-requirements-win32-x64.txt");
const notices = path.join(__dirname, "agent-runtime-notices.txt");
// Git for Windows can put GNU tar first on PATH; it treats drive letters as remote hosts.
const windowsTar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
const python = {
    name: "python-3.13.17-embed-amd64.zip",
    url: "https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip",
    hash: "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38"
};
const ffmpeg = {
    name: "ffmpeg-n8.1.4-win64-lgpl-shared-8.1.zip",
    url: "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-12-03-12-48/ffmpeg-n8.1.4-win64-lgpl-shared-8.1.zip",
    hash: "9b5b520180e6b356a4b8d56ec350fb48d6bb648caaedc5a156dfdbba8a0b5f1f"
};
const ffmpegBuild = {
    name: "ffmpeg-build-scripts.tar.gz",
    url: "https://codeload.github.com/FFmpeg-Builds/FFmpeg-Builds/tar.gz/451e14d68f79cb7aa7916ff7f50961fc306ffb1f",
    hash: "5be93bc3eb7be9bb2000ef2094dc53ac0e05232bae72e26bab094549b3b52c54"
};
const ffmpegSource = {
    name: "ffmpeg-8.1.4.tar.xz",
    url: "https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz",
    hash: "8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac"
};

async function digest(file) {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
}

async function hasDigest(file, expected) {
    try {
        return await digest(file) === expected;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return false;
    }
}

async function acquire(asset) {
    const destination = path.join(cache, asset.name);
    if (await hasDigest(destination, asset.hash)) return destination;
    const temporary = path.join(cache, randomUUID() + ".download");
    try {
        console.log(`Downloading ${asset.name}`);
        const response = await fetch(asset.url, { signal: AbortSignal.timeout(300_000) });
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status} for ${asset.url}`);
        await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: "wx" }));
        if (!await hasDigest(temporary, asset.hash)) throw new Error(`SHA-256 mismatch for ${asset.name}`);
        await fs.rename(temporary, destination);
        return destination;
    } finally {
        await fs.rm(temporary, { force: true });
    }
}

function run(executable, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(executable, args, { windowsHide: true, stdio: "inherit" });
        child.once("error", reject);
        child.once("exit", (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(`${executable} failed (${signal || code}).`));
        });
    });
}

async function installWheels(destination) {
    const args = ["-m", "pip", "--isolated", "--disable-pip-version-check", "install",
        "--index-url", "https://pypi.org/simple", "--platform", "win_amd64", "--implementation", "cp",
        "--python-version", "3.13", "--only-binary=:all:", "--no-deps", "--require-hashes", "--no-compile",
        "--target", destination, "--requirement", requirements];
    const buildPython = process.env.AIUI_RUNTIME_BUILD_PYTHON || "python";
    try {
        await run(buildPython, args);
    } catch (error) {
        if (error.code !== "ENOENT" || process.env.AIUI_RUNTIME_BUILD_PYTHON) throw error;
        await run("py", ["-3", ...args]);
    }
}

async function installPython(destination) {
    await fs.mkdir(destination);
    await run(windowsTar, ["-xf", await acquire(python), "-C", destination]);
    const names = await fs.readdir(destination);
    const pathFile = names.find(name => /^python\d+\._pth$/.test(name));
    if (!pathFile) throw new Error("Embedded Python _pth file is missing.");
    const configuration = path.join(destination, pathFile);
    await fs.appendFile(configuration, "\nLib\\site-packages\n");
    await installWheels(path.join(destination, "Lib", "site-packages"));
    await fs.copyFile(path.join(destination, "python.exe"), path.join(destination, "python3.exe"));
    await run(path.join(destination, "python.exe"), ["-B", "-c",
        "import docx, pptx, openpyxl, xlsxwriter, pypdf, reportlab, pdfplumber, pypdfium2, PIL; import sys; print(sys.version)"]);
}

async function installFfmpeg(destination) {
    await fs.mkdir(destination);
    const [binary, buildSource, upstreamSource] = await Promise.all([
        acquire(ffmpeg), acquire(ffmpegBuild), acquire(ffmpegSource)
    ]);
    await run(windowsTar, ["-xf", binary, "-C", destination, "--strip-components", "1"]);
    await fs.rm(path.join(destination, "bin", "ffplay.exe"), { force: true });
    const sources = path.join(destination, "source");
    await fs.mkdir(sources);
    await fs.copyFile(buildSource, path.join(sources, ffmpegBuild.name));
    await fs.copyFile(upstreamSource, path.join(sources, ffmpegSource.name));
    for (const tool of ["ffmpeg.exe", "ffprobe.exe"]) {
        await run(path.join(destination, "bin", tool), ["-version"]);
    }
}

async function isPrepared(signature) {
    const required = [
        "python/python.exe", "python/python3.exe", "python/LICENSE.txt",
        "ffmpeg/bin/ffmpeg.exe", "ffmpeg/bin/ffprobe.exe", "ffmpeg/source/ffmpeg-build-scripts.tar.gz",
        "ffmpeg/source/ffmpeg-8.1.4.tar.xz",
        "THIRD-PARTY-NOTICES.txt"
    ];
    try {
        if ((await fs.readFile(path.join(output, ".aiui-runtime"), "utf8")).trim() !== signature) return false;
        await Promise.all(required.map(name => fs.access(path.join(output, name))));
        return true;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return false;
    }
}

async function prepare() {
    if (process.platform !== "win32" || process.arch !== "x64") {
        throw new Error("Agent runtime staging currently requires a Windows x64 host.");
    }
    await fs.mkdir(runtimeRoot, { recursive: true });
    const expectedRoot = path.join(await fs.realpath(repository), ".agent-runtime");
    if ((await fs.realpath(runtimeRoot)).toLowerCase() !== expectedRoot.toLowerCase()) {
        throw new Error(".agent-runtime must be a directory inside this checkout.");
    }
    await fs.mkdir(cache, { recursive: true });
    const signature = createHash("sha256")
        .update(await fs.readFile(__filename)).update(await fs.readFile(requirements))
        .update(await fs.readFile(notices)).digest("hex");
    if (await isPrepared(signature)) {
        console.log("Windows x64 Agent runtime is ready.");
        return;
    }

    const stage = await fs.mkdtemp(path.join(runtimeRoot, "stage-"));
    try {
        const installs = await Promise.allSettled([
            installPython(path.join(stage, "python")),
            installFfmpeg(path.join(stage, "ffmpeg"))
        ]);
        const failure = installs.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
        await fs.copyFile(notices, path.join(stage, "THIRD-PARTY-NOTICES.txt"));
        await fs.copyFile(requirements, path.join(stage, "python", "requirements.txt"));
        await fs.writeFile(path.join(stage, ".aiui-runtime"), signature + "\n");
        if (await isPrepared(signature)) return;
        const previous = path.join(runtimeRoot, `previous-${randomUUID()}`);
        const movedPrevious = await fs.rename(output, previous).then(() => true, error => {
            if (error.code === "ENOENT") return false;
            throw error;
        });
        try {
            await fs.rename(stage, output);
        } catch (error) {
            if (movedPrevious) await fs.rename(previous, output);
            throw error;
        }
        if (movedPrevious) await fs.rm(previous, { recursive: true, force: true });
        console.log("Prepared Windows x64 Agent runtime.");
    } finally {
        await fs.rm(stage, { recursive: true, force: true });
    }
}

prepare().catch(error => {
    console.error(`[Agent runtime] ${error.message}`);
    process.exitCode = 1;
});
