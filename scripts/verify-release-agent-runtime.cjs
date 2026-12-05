"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { fileURLToPath } = require("node:url");
const WebSocket = require("ws");

const isWindows = process.platform === "win32";
const chatId = "release-runtime-smoke";
const python = isWindows ? "python" : "python3";
const fixture = String.raw`import json
import os
import shutil
import sys

from docx import Document
from openpyxl import Workbook, load_workbook
from PIL import Image
from pptx import Presentation
from pypdf import PdfReader
from pypdfium2 import PdfDocument
from reportlab.pdfgen import canvas
import pdfplumber
import xlsxwriter

message = "AIUI packaged Agent runtime"
doc = Document()
doc.add_paragraph(message)
doc.save("test.docx")
assert Document("test.docx").paragraphs[0].text == message

ppt = Presentation()
slide = ppt.slides.add_slide(ppt.slide_layouts[0])
slide.shapes.title.text = message
ppt.save("test.pptx")
assert Presentation("test.pptx").slides[0].shapes.title.text == message

book = Workbook()
book.active["A1"] = message
book.save("test.xlsx")
assert load_workbook("test.xlsx").active["A1"].value == message
with xlsxwriter.Workbook("formula.xlsx") as book:
    book.add_worksheet().write_formula("A1", "=SUM(2,3)", None, 5)
assert load_workbook("formula.xlsx", data_only=True).active["A1"].value == 5

document = canvas.Canvas("test.pdf")
document.drawString(72, 750, message)
document.save()
assert message in PdfReader("test.pdf").pages[0].extract_text()
with pdfplumber.open("test.pdf") as pdf:
    assert message in pdf.pages[0].extract_text()
with PdfDocument("test.pdf") as pdf:
    pdf[0].render(scale=0.5).to_pil().save("test.png")
with Image.open("test.png") as image:
    image.verify()

print(json.dumps({
    "executable": sys.executable,
    "python": shutil.which(sys.argv[1]),
    "ffmpeg": shutil.which("ffmpeg"),
    "ffprobe": shutil.which("ffprobe"),
    "env": {name: os.environ.get("AIUI_" + name.upper())
            for name in ("python", "ffmpeg", "ffprobe")},
    "version": ".".join(map(str, sys.version_info[:3]))
}))
`;

async function waitFor(label, check, timeoutMs = 40000) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    do {
        try {
            const value = await check();
            if (value) return value;
        } catch (error) {
            lastError = error;
        }
        await sleep(150);
    } while (Date.now() < deadline);
    throw new Error(`Timed out waiting for ${label}`, { cause: lastError });
}

function isolatedEnvironment(scratch) {
    const omitted = new Set([
        "PATH", "AIUI_PYTHON", "AIUI_FFMPEG", "AIUI_FFPROBE", "AIUI_AGENT_RUNTIME_PATH", "ELECTRON_RUN_AS_NODE",
        "PYTHONHOME", "PYTHONPATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH", "DYLD_FALLBACK_LIBRARY_PATH"
    ]);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !omitted.has(key.toUpperCase())));
    if (isWindows) {
        const systemRoot = process.env.SystemRoot;
        assert.ok(systemRoot, "Windows system directory is required");
        env.Path = [path.join(systemRoot, "System32"), systemRoot, path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0")].join(path.delimiter);
        env.TEMP = scratch;
        env.TMP = scratch;
    } else {
        env.PATH = "/usr/bin:/bin";
    }
    return env;
}

async function connect(target) {
    const socket = new WebSocket(target.webSocketDebuggerUrl, { handshakeTimeout: 10000 });
    let nextId = 0;
    const pending = new Map();
    socket.on("message", raw => {
        const { id, result, error } = JSON.parse(raw);
        const reply = pending.get(id);
        if (!reply) return;
        pending.delete(id);
        clearTimeout(reply.timer);
        if (error) reply.reject(new Error(error.message));
        else reply.resolve(result);
    });
    socket.on("close", () => {
        for (const { reject, timer } of pending.values()) {
            clearTimeout(timer);
            reject(new Error("Chromium debugger disconnected"));
        }
        pending.clear();
    });
    await new Promise((resolve, reject) => {
        socket.once("open", resolve);
        socket.on("error", reject);
    });
    return {
        async evaluate(expression) {
            const result = await new Promise((resolve, reject) => {
                const id = ++nextId;
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error("Chromium debugger response timed out"));
                }, 40000);
                pending.set(id, { resolve, reject, timer });
                socket.send(JSON.stringify({
                    id,
                    method: "Runtime.evaluate",
                    params: { expression, returnByValue: true, awaitPromise: true }
                }));
            });
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result?.value;
        },
        close: () => socket.terminate()
    };
}

async function stopApp(child) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (isWindows) {
        const kill = spawn(path.join(process.env.SystemRoot, "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore", windowsHide: true
        });
        await new Promise(resolve => {
            kill.once("error", () => { child.kill(); resolve(); });
            kill.once("exit", resolve);
        });
    } else {
        try {
            process.kill(-child.pid, "SIGTERM");
        } catch (error) {
            if (error.code !== "ESRCH") throw error;
        }
    }
}

async function canonical(file) {
    const resolved = await fs.realpath(file);
    return isWindows ? resolved.toLowerCase() : resolved;
}

async function verifyTools(evaluate, resources) {
    const tool = (name, args, extras = {}) => evaluate(`window.electronAPI.executeAgentTool(${JSON.stringify({
        chatId, name, arguments: args, ...extras
    })})`);
    const shell = (id, command) => tool("run_shell", { command, description: id }, {
        executionId: `release-${id}`, timeoutMs: 25000
    });
    const workspace = await evaluate(`window.electronAPI.getAgentWorkspace(${JSON.stringify(chatId)})`);
    assert.ok(workspace?.exists, JSON.stringify(workspace));
    assert.match(workspace.environment, /Bundled Agent Shell commands:.*python.*ffmpeg.*ffprobe/i);
    const setup = await shell("python", `${python} -X utf8 -B runtime-smoke.py ${python}`);
    assert.equal(setup?.exitCode, 0, JSON.stringify(setup));
    const resolved = JSON.parse(setup.stdout.trim().split(/\r?\n/).at(-1));
    const runtime = path.join(resources, "agent-runtime");
    const executables = isWindows
        ? { python: "python/python.exe", ffmpeg: "ffmpeg/bin/ffmpeg.exe", ffprobe: "ffmpeg/bin/ffprobe.exe" }
        : { python: "python/bin/python3", ffmpeg: "ffmpeg/bin/ffmpeg", ffprobe: "ffmpeg/bin/ffprobe" };
    for (const [name, relative] of Object.entries(executables)) {
        const expected = await canonical(path.join(runtime, relative));
        assert.ok(expected.startsWith((await canonical(runtime)) + path.sep), `${name} must be bundled`);
        assert.equal(await canonical(resolved[name]), expected, `${name} must resolve through packaged PATH`);
        assert.equal(await canonical(resolved.env[name]), expected, `${name} Agent environment path`);
    }
    assert.equal(await canonical(resolved.executable), await canonical(path.join(runtime, executables.python)));

    const pdf = await tool("read_pdf", { path: "test.pdf" });
    assert.ok(pdf?.success && pdf.pages[0]?.text.includes("AIUI packaged Agent runtime"), JSON.stringify(pdf));

    const recipes = [
        ["mp4", "mpeg4", "-f lavfi -i testsrc2=size=160x96:rate=12 -t 1 -c:v mpeg4 -pix_fmt yuv420p"],
        ["gif", "gif", "-i test.mp4 -loop 0"]
    ];
    for (const [ext, codec, args] of recipes) {
        const id = `release-encode-${ext}`;
        const encoding = await tool("start_process", {
            process_id: id,
            command: `ffmpeg -nostdin -hide_banner -loglevel error -y ${args} test.${ext}`
        });
        assert.ok(encoding?.success, JSON.stringify(encoding));
        const encoded = await waitFor(`Agent background FFmpeg ${ext}`, async () => {
            const result = await tool("read_process_output", { process_id: id });
            return result?.running === false && result;
        });
        assert.equal(encoded.exitCode, 0, JSON.stringify(encoded));
        const probe = await shell(ext, `ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height -of json test.${ext}`);
        assert.equal(probe?.exitCode, 0, JSON.stringify(probe));
        assert.deepEqual(JSON.parse(probe.stdout).streams, [{ codec_name: codec, width: 160, height: 96 }]);
    }
    console.log(`Packaged Agent verified on ${process.platform}-${process.arch}: Python ${resolved.version} wrote Word, Excel, PowerPoint and PDF. FFmpeg wrote MP4 and GIF, verified by ffprobe.`);
}

async function main() {
    const [, , suppliedExecutable, suppliedResources] = process.argv;
    assert.ok(suppliedExecutable, "Usage: node scripts/verify-release-agent-runtime.cjs <executable> [resources directory]");
    const executable = await fs.realpath(suppliedExecutable);
    const tempRoot = await fs.realpath(os.tmpdir());
    const scratch = await fs.mkdtemp(path.join(tempRoot, "aiui-runtime-check-"));
    const profile = path.join(scratch, "profile");
    const workspace = path.join(scratch, "验收 工作区");
    let cdp;
    let child;
    let launchError;
    let output = "";
    try {
        await fs.mkdir(profile);
        await fs.mkdir(workspace);
        await fs.writeFile(path.join(profile, "agent-workspaces.json"), JSON.stringify({ [chatId]: workspace }));
        await fs.writeFile(path.join(workspace, "runtime-smoke.py"), fixture);
        const args = [`--user-data-dir=${profile}`, "--remote-debugging-port=0", "--disable-gpu"];
        if (process.platform === "linux") args.push("--no-sandbox");
        child = spawn(executable, args, {
            env: isolatedEnvironment(scratch), detached: !isWindows, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
        });
        child.on("error", error => { launchError = String(error); });
        child.on("exit", (code, signal) => { if (code || signal) launchError = `${code ?? signal}`; });
        for (const stream of [child.stdout, child.stderr]) {
            stream.on("data", chunk => { output = (output + String(chunk)).slice(-6000); });
        }
        const target = await waitFor("the packaged Electron window", async () => {
            if (launchError) throw new Error(`Electron exited: ${launchError}`);
            const activePort = await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8");
            const port = Number(activePort.split("\n")[0]);
            assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
            const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
            return (await response.json()).find(tab => tab.url.endsWith("/app.asar/src/index.html"));
        }, 90000);
        const resources = path.resolve(path.dirname(fileURLToPath(target.url)), "..", "..");
        if (suppliedResources) {
            assert.equal(await canonical(resources), await canonical(suppliedResources), "the launched renderer belongs to this artifact");
        }
        cdp = await connect(target);
        await waitFor("Agent preload", () => cdp.evaluate("typeof window.electronAPI?.executeAgentTool === 'function'"));
        await verifyTools(cdp.evaluate, resources);
    } catch (error) {
        if (output) console.error(output);
        throw error;
    } finally {
        cdp?.close();
        if (child) await stopApp(child);
        // Only remove the exact scratch folder created above.
        if (path.dirname(await fs.realpath(scratch)) === tempRoot) {
            await fs.rm(scratch, { recursive: true, force: true, maxRetries: 12, retryDelay: 150 });
        }
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
