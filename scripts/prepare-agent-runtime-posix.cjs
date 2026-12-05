"use strict";

const { spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { createReadStream, createWriteStream } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const repository = path.resolve(__dirname, "..");
const runtimeRoot = path.join(repository, ".agent-runtime");
const target = `${process.platform}-${process.arch}`;
const output = path.join(runtimeRoot, target);
const cache = path.join(runtimeRoot, "cache");
const requirements = path.join(__dirname, `agent-runtime-requirements-${target}.txt`);
const pythonRelease = "20261201";
const pythonVersion = "3.13.18";
const pythonTargets = {
    "darwin-arm64": {
        upstream: "aarch64-apple-darwin",
        hash: "2b0c3a141c5af9ea19383ecfc42fd52158e9ef74cfdaf5a18050534436bf27b1"
    },
    "linux-x64": {
        upstream: "x86_64-unknown-linux-gnu",
        hash: "74476ed07c13f985dec8d55715c71154c1b2e88c9bcd0ef3c3ed39e8e14fef0c"
    }
};
const ffmpeg = {
    name: "ffmpeg-8.1.4.tar.xz",
    url: "https://ffmpeg.org/releases/ffmpeg-8.1.4.tar.xz",
    hash: "8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac"
};
const ffmpegConfigure = [
    "--disable-autodetect", "--enable-zlib",
    "--disable-gpl", "--disable-nonfree", "--disable-version3",
    "--disable-doc", "--disable-debug", "--disable-ffplay",
    "--disable-shared", "--enable-static"
];
const platformConfigure = process.platform === "darwin" ? ["--enable-videotoolbox"] : ["--disable-x86asm"];
const buildEnv = process.platform === "darwin"
    ? { ...process.env, MACOSX_DEPLOYMENT_TARGET: "13.0" }
    : process.env;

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
    const temporary = path.join(cache, `${randomUUID()}.download`);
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

function run(program, args, cwd) {
    return new Promise((resolve, reject) => {
        const child = spawn(program, args, { cwd, env: buildEnv, stdio: "inherit" });
        child.once("error", reject);
        child.once("close", (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(`${program} failed (${signal || code}).`));
        });
    });
}

async function installPython(stage, destination) {
    const { upstream, hash } = pythonTargets[target];
    const name = `cpython-${pythonVersion}+${pythonRelease}-${upstream}-install_only.tar.gz`;
    const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${pythonRelease}/${encodeURIComponent(name)}`;
    const archive = await acquire({ name, url, hash });
    await run("tar", ["-xf", archive, "-C", stage]);
    const executable = path.join(destination, "bin", "python3");
    const alias = path.join(destination, "bin", "python");
    if (!(await fs.stat(alias).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return null;
    }))) {
        await fs.symlink("python3", alias);
    }
    await run(executable, ["-I", "-m", "pip", "--isolated", "--disable-pip-version-check", "install",
        "--index-url", "https://pypi.org/simple", "--only-binary=:all:", "--no-deps",
        "--require-hashes", "--no-compile", "--requirement", requirements], stage);
    await fs.copyFile(requirements, path.join(destination, "requirements-aiui.txt"));
    await run(executable, ["-I", "-B", "-c",
        "import docx, pptx, openpyxl, xlsxwriter, pypdf, reportlab, pdfplumber, pypdfium2, PIL; import sys; print(sys.version)"], stage);
}

async function installFfmpeg(buildRoot, destination) {
    const source = path.join(buildRoot, "ffmpeg");
    const binary = path.join(destination, "bin");
    const sources = path.join(destination, "source");
    await fs.mkdir(source, { recursive: true });
    await fs.mkdir(binary, { recursive: true });
    await fs.mkdir(sources, { recursive: true });
    const archive = await acquire(ffmpeg);
    await run("tar", ["-xf", archive, "--strip-components", "1", "-C", source]);
    await run("./configure", [...ffmpegConfigure, ...platformConfigure], source);
    const jobs = Math.min(Math.max(os.availableParallelism(), 1), 8);
    await run("make", [`-j${jobs}`, "ffmpeg", "ffprobe"], source);
    for (const command of ["ffmpeg", "ffprobe"]) {
        const bundled = path.join(binary, command);
        await fs.copyFile(path.join(source, command), bundled);
        await fs.chmod(bundled, 0o755);
        await run(bundled, ["-version"], buildRoot);
    }
    for (const filename of ["LICENSE.md", "COPYING.LGPLv2.1", "COPYING.LGPLv3"]) {
        await fs.copyFile(path.join(source, filename), path.join(destination, filename));
    }
    await fs.copyFile(archive, path.join(sources, ffmpeg.name));
    await fs.writeFile(path.join(sources, "configure-options.txt"),
        `${process.platform === "darwin" ? "MACOSX_DEPLOYMENT_TARGET=13.0 " : ""}./configure ${[...ffmpegConfigure, ...platformConfigure].join(" ")}\nmake ffmpeg ffprobe\n`);
}

async function isPrepared(signature) {
    try {
        const stamp = await fs.readFile(path.join(output, ".aiui-runtime"), "utf8");
        if (stamp.trim() !== signature) return false;
        await Promise.all(["python/bin/python3", "python/bin/python", "ffmpeg/bin/ffmpeg", "ffmpeg/bin/ffprobe",
            `ffmpeg/source/${ffmpeg.name}`, "THIRD-PARTY-NOTICES.txt"].map(name => fs.access(path.join(output, name))));
        return true;
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        return false;
    }
}

async function prepare() {
    if (!Object.hasOwn(pythonTargets, target)) {
        throw new Error(`A native Agent runtime is unavailable for ${target}.`);
    }
    await fs.mkdir(runtimeRoot, { recursive: true });
    if (await fs.realpath(runtimeRoot) !== path.join(await fs.realpath(repository), ".agent-runtime")) {
        throw new Error(".agent-runtime must be a directory inside this checkout.");
    }
    await fs.mkdir(cache, { recursive: true });
    const signature = createHash("sha256").update(await fs.readFile(__filename))
        .update(await fs.readFile(requirements)).digest("hex");
    if (await isPrepared(signature)) {
        console.log(`Agent runtime is ready for ${target}.`);
        return;
    }

    const work = await fs.mkdtemp(path.join(runtimeRoot, "posix-stage-"));
    try {
        const stage = path.join(work, "resources");
        await fs.mkdir(stage);
        const installs = await Promise.allSettled([
            installPython(stage, path.join(stage, "python")),
            installFfmpeg(work, path.join(stage, "ffmpeg"))
        ]);
        const failure = installs.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
        await fs.writeFile(path.join(stage, "THIRD-PARTY-NOTICES.txt"),
            `AIUI Agent runtime for ${target}\n\n` +
            `CPython ${pythonVersion} and its bundled dependencies, Python Software Foundation and contributors.\n` +
            `Standalone distribution and build source: https://github.com/astral-sh/python-build-standalone/releases/tag/${pythonRelease}\n` +
            "Licenses and copyright notices accompany Python and the installed wheels. " +
            "Versions and hashes are in python/requirements-aiui.txt. Wheel source archives are available from https://pypi.org/.\n\n" +
            "FFmpeg 8.1.4, the FFmpeg developers. LGPL license and notices: ffmpeg/. " +
            "Source and build instructions: ffmpeg/source/.\n" + ffmpeg.url + "\n");
        await fs.writeFile(path.join(stage, ".aiui-runtime"), signature + "\n");
        if (await isPrepared(signature)) return;
        const previous = path.join(work, "previous");
        const movedPrevious = await fs.rename(output, previous).then(() => true, error => {
            if (error.code !== "ENOENT") throw error;
            return false;
        });
        try {
            await fs.rename(stage, output);
        } catch (error) {
            if (movedPrevious) await fs.rename(previous, output);
            throw error;
        }
        console.log(`Prepared Agent runtime for ${target}.`);
    } finally {
        await fs.rm(work, { recursive: true, force: true });
    }
}

prepare().catch(error => {
    console.error(`[Agent runtime] ${error.message}`);
    process.exitCode = 1;
});
