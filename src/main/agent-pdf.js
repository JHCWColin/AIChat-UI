const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const path = require("node:path");
const { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
const { resolveWorkspacePath } = require("./agent-tools");

const MAX_PDF_BYTES = 32 * 1024 * 1024;
const MAX_PAGES_PER_READ = 5;
const MAX_CHARACTERS_PER_PAGE = 5000;
const PDF_TIMEOUT_MS = 25000;

async function extractPages({ file, startPage, endPage }) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of createReadStream(file, { end: MAX_PDF_BYTES })) {
        bytes += chunk.byteLength;
        if (bytes > MAX_PDF_BYTES) return { success: false, error: "The PDF exceeds the 32 MiB reading limit." };
        chunks.push(chunk);
    }
    const data = Buffer.concat(chunks, bytes);
    const { getDocumentProxy } = await import("unpdf");
    const document = await getDocumentProxy(data, { useSystemFonts: false, useWasm: false, isEvalSupported: false });
    try {
        const totalPages = document.numPages;
        if (startPage > totalPages) {
            return { success: false, totalPages, error: "start_page exceeds the PDF page count." };
        }
        const lastPage = Math.min(endPage, totalPages);
        const pages = [];
        for (let number = startPage; number <= lastPage; number++) {
            const page = await document.getPage(number);
            const { items } = await page.getTextContent();
            const text = items.map(item => (item.str || "") + (item.hasEOL ? "\n" : "")).join("").trim();
            const truncated = text.length > MAX_CHARACTERS_PER_PAGE;
            const excerpt = truncated ? text.slice(0, MAX_CHARACTERS_PER_PAGE).replace(/[\uD800-\uDBFF]$/, "") : text;
            pages.push({ page: number, text: excerpt, truncated });
            page.cleanup();
        }
        return { success: true, totalPages, pages, nextPage: lastPage < totalPages ? lastPage + 1 : null };
    } finally {
        await document.loadingTask.destroy();
    }
}

function readInWorker(file, startPage, endPage) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(__filename, {
            workerData: { file, startPage, endPage },
            resourceLimits: { maxOldGenerationSizeMb: 256 }
        });
        const timer = setTimeout(() => {
            reject(new Error("PDF text extraction timed out."));
            void worker.terminate();
        }, PDF_TIMEOUT_MS);
        worker.once("message", result => {
            clearTimeout(timer);
            resolve(result);
        });
        worker.once("error", error => {
            clearTimeout(timer);
            reject(error);
        });
        worker.once("exit", () => {
            clearTimeout(timer);
            reject(new Error("The PDF reader stopped before returning a result."));
        });
    });
}

async function readAgentPdf(workspace, args) {
    const startPage = args.start_page ?? 1;
    const endPage = args.end_page ?? startPage + MAX_PAGES_PER_READ - 1;
    if (!Number.isSafeInteger(startPage) || !Number.isSafeInteger(endPage) || startPage < 1 ||
        endPage < startPage || endPage - startPage >= MAX_PAGES_PER_READ) {
        return { success: false, error: "Use a range of 1 to 5 pages with positive integer page numbers." };
    }
    try {
        if (typeof args.path !== "string" || path.extname(args.path.trim()).toLowerCase() !== ".pdf") {
            return { success: false, error: "A workspace PDF path is required." };
        }
        const { workspaceReal, targetPath } = await resolveWorkspacePath(workspace, args.path);
        const stat = await fs.stat(targetPath);
        if (!stat.isFile()) return { success: false, error: "The PDF path must refer to a file." };
        if (stat.size > MAX_PDF_BYTES) return { success: false, error: "The PDF exceeds the 32 MiB reading limit." };
        return { path: path.relative(workspaceReal, targetPath), ...await readInWorker(targetPath, startPage, endPage) };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

if (isMainThread) {
    module.exports = { readAgentPdf };
} else {
    extractPages(workerData).then(
        result => parentPort.postMessage(result),
        error => parentPort.postMessage({ success: false, error: error.message })
    );
}
