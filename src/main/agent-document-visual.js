const { execFile } = require("node:child_process");
const { createReadStream } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { pathToFileURL } = require("node:url");
const { resolveWorkspacePath } = require("./agent-tools");
const { resolveAgentRuntime } = require("./agent-runtime");
const { kindFor, maxFileBytes } = require("../shared/document-visual");

const execute = promisify(execFile);
const IMAGE_LIMIT = 3 * 1024 * 1024;
const PREVIEW_SIZE = new Map([["low", 1000], ["medium", 1600], ["high", 2400]]);
const OFFICE_PROFILE = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>0</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>1</value></prop>
  </item>
</oor:items>`;

async function findLibreOffice() {
    const windows = process.platform === "win32";
    const executable = windows ? "soffice.com" : "soffice";
    const directories = (process.env.PATH || "").split(path.delimiter).map(item => item.replace(/^"(.*)"$/, "$1"));
    if (windows) {
        for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
            if (root) directories.push(path.join(root, "LibreOffice", "program"));
        }
    } else if (process.platform === "darwin") {
        directories.push("/Applications/LibreOffice.app/Contents/MacOS",
            path.join(os.homedir(), "Applications/LibreOffice.app/Contents/MacOS"));
    }
    for (const directory of directories.filter(item => path.isAbsolute(item))) {
        const candidate = path.join(directory, executable);
        try {
            if ((await fs.stat(candidate)).isFile()) return candidate;
        } catch (_) { /* Try the next installation directory. */ }
    }
    throw new Error("Visual rendering for this format requires LibreOffice. Install it or use a PDF exported from the document.");
}

async function runRenderer(executable, args, cwd, timeout, label) {
    const pending = execute(executable, args, { cwd, windowsHide: true, maxBuffer: 256 * 1024 });
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        const child = pending.child;
        if (process.platform === "win32" && path.basename(executable) === "soffice.com" && child.pid) {
            // The Windows launcher starts soffice.bin. Terminate the conversion's process tree.
            const taskkill = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
            execFile(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 4000 },
                () => child.kill("SIGKILL"));
        } else {
            child.kill("SIGKILL");
        }
    }, timeout);
    try {
        const { stdout } = await pending;
        if (!timedOut) return stdout;
    } catch (error) {
        if (!timedOut) throw error;
    } finally {
        clearTimeout(timer);
    }
    throw Object.assign(new Error(`${label} timed out.`), { code: "ETIMEDOUT" });
}

async function exportOfficeFile(input, directory, kind) {
    const executable = await findLibreOffice();
    const profile = path.join(directory, "profile");
    await fs.mkdir(path.join(profile, "user"), { recursive: true });
    await fs.writeFile(path.join(profile, "user", "registrymodifications.xcu"), OFFICE_PROFILE);
    const filter = kind === "slide" ? 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}' : "pdf";
    try {
        await runRenderer(executable, [
            `-env:UserInstallation=${pathToFileURL(profile).href}`,
            "--headless", "--norestore", "--convert-to", filter, "--outdir", directory, input
        ], directory, 60000, "LibreOffice conversion");
    } catch (error) {
        if (error.code === "ETIMEDOUT") throw error;
        throw new Error("LibreOffice could not convert this document to PDF.");
    }
    const pdf = path.join(directory, "source.pdf");
    const info = await fs.stat(pdf).catch(() => null);
    if (!info?.isFile() || info.size === 0) {
        throw new Error("LibreOffice did not produce a PDF. Check that the document opens and is unlocked.");
    }
    if (info.size > 100 * 1024 * 1024) throw new Error("The rendered document exceeds 100 MiB.");
    return pdf;
}

async function viewDocumentPage(workspace, args = {}, attachment) {
    const page = args.page ?? 1;
    const detail = args.detail ?? "high";
    const edge = PREVIEW_SIZE.get(detail);
    if (!Number.isSafeInteger(page) || page < 1) return { success: false, error: "page must be a positive integer." };
    if (!edge) return { success: false, error: "detail must be low, medium, or high." };
    let directory;
    try {
        if ((args.path != null && typeof args.path !== "string") ||
            (args.attachment_id != null && typeof args.attachment_id !== "string")) {
            throw new Error("path and attachment_id must be strings.");
        }
        const isAttachment = Boolean(args.attachment_id?.trim());
        if (Boolean(args.path?.trim()) === isAttachment) {
            throw new Error("Provide exactly one workspace path or attachment_id.");
        }
        let name;
        let bytes;
        if (isAttachment) {
            if (typeof attachment?.name !== "string" ||
                !(attachment.bytes instanceof Uint8Array)) {
                throw new Error("The original attachment is unavailable. Attach it again or provide a workspace path.");
            }
            name = attachment.name;
            bytes = attachment.bytes;
        } else {
            if (!workspace) throw new Error("bound workspace is unavailable");
            const { workspaceReal, targetPath } = await resolveWorkspacePath(workspace, args.path);
            const info = await fs.stat(targetPath);
            if (!info.isFile()) throw new Error("The path must refer to a file.");
            if (info.size > maxFileBytes) throw new Error("The file exceeds 50 MiB.");
            name = path.relative(workspaceReal, targetPath).split(path.sep).join("/");
            if (!kindFor(name)) throw new Error("This file format has no visual renderer.");
            const chunks = [];
            for await (const chunk of createReadStream(targetPath, { end: maxFileBytes })) chunks.push(chunk);
            bytes = Buffer.concat(chunks);
        }
        const kind = kindFor(name);
        if (!kind) throw new Error("This file format has no visual renderer.");
        if (bytes.byteLength === 0) throw new Error("The file is empty.");
        if (bytes.byteLength > maxFileBytes) throw new Error("The file exceeds 50 MiB.");
        directory = await fs.mkdtemp(path.join(os.tmpdir(), "aiui-document-"));
        const input = path.join(directory, "source" + path.extname(name.trim()).toLowerCase());
        await fs.writeFile(input, bytes);
        const direct = kind === "frame" || kind === "pdf";
        const source = direct ? input : await exportOfficeFile(input, directory, kind);
        const python = resolveAgentRuntime().python || (process.platform === "win32" ? "python" : "python3");
        const script = await fs.readFile(path.join(__dirname, "render-document-page.py"), "utf8");
        let result;
        try {
            result = JSON.parse(await runRenderer(python, [
                "-I", "-B", "-X", "utf8", "-c", script, source, kind, String(page), String(edge), String(IMAGE_LIMIT)
            ], directory, 25000, "Page rendering"));
        } catch (error) {
            if (error.code === "ENOENT") throw new Error("Page rendering requires the bundled Agent Python runtime or a system Python with pypdfium2 and Pillow.");
            if (error.code === "ETIMEDOUT") throw error;
            throw new Error("The page renderer stopped before returning an image.");
        }
        const metadata = { path: name, pageKind: kind === "pdf" ? "page" : kind, page, ...result };
        if (!result.success) return metadata;
        const image = await fs.readFile(path.join(directory, "page-image"));
        if (image.length > IMAGE_LIMIT) throw new Error("The page image is too large. Retry with lower detail.");
        return { ...metadata, fileSize: image.length, dataUrl: `data:${result.mimeType};base64,${image.toString("base64")}` };
    } catch (error) {
        return { success: false, error: error.message };
    } finally {
        if (directory) await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
}

module.exports = { viewDocumentPage };
