"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("native glow, idle timing and coordinate mapping work without displaying windows", { skip: process.platform !== "win32" }, () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "aiui-computer-use-test-"));
    try {
        const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
        const executable = path.join(temp, "ComputerUseHeadless.exe");
        const native = path.join(__dirname, "../native/computer-use");
        execFileSync(compiler, ["/nologo", "/platform:x64", "/main:ComputerUseHeadless", `/out:${executable}`,
            "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", path.join(__dirname, "computer-use-headless.cs"),
            ...["DesktopOverlay.cs", "DesktopFrame.cs", "Win32.cs"].map(name => path.join(native, name))
        ], { windowsHide: true });
        assert.match(execFileSync(executable, { windowsHide: true, encoding: "utf8" }), /coordinate checks passed/);
    } finally {
        fs.rmSync(temp, { recursive: true, force: true });
    }
});

test("revoking a desktop tool adds a context notice and drops its screenshot while leaving the Agent running", async () => {
    for (const reason of ["escape", "stop_button", "menu"]) {
        let click, notifyStop, completeInput, requestInput;
        let interrupted = 0;
        const requests = [];
        const button = { style: {}, setAttribute() {}, addEventListener(name, listener) { click = listener; } };
        const api = {
            available: async () => true, authorize: async () => "grant", begin: async () => true,
            finish: async () => {}, revoke: async () => {}, onStop(listener) { notifyStop = listener; }
        };
        const sandbox = {
            electronAPI: {
                computerUse: api,
                async executeAgentTool(request) {
                    requests.push(request);
                    if (request.arguments.action === "click")
                        return new Promise(resolve => { completeInput = resolve; requestInput = request; });
                    const list = request.arguments.action === "list_windows";
                    return { success: true, observation: { frame_id: list ? "listed" : "frame", width: 100, height: 100,
                        foreground_title: list ? "Test application" : "AIUI", native_menu_active: false },
                        windows: list ? [{ window_id: "window-1", title: "Test application" }] : null,
                        dataUrl: "data:image/png;base64,AA==" };
                }
            },
            interruptAgentComputerRequest() { interrupted++; },
            stopAgentTask() { assert.fail("Revocation must not stop the Agent"); },
            I18N: { label: String },
            document: { body: { insertAdjacentHTML() {} }, getElementById(id) {
                if (id === "desktop-work-entry-btn") return { insertAdjacentHTML() {} };
                if (id === "computer-use-entry-btn") return button;
                if (id === "attach-plus-btn") return { toggleAttribute() {} };
                return {};
            } },
            isGenerating: false,
            closeAttachMenu() {}, openAnimatedModal() {}, closeAnimatedModal() {}
        };
        sandbox.window = sandbox;
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../renderer/agent-computer-use.js"), "utf8"), sandbox);
        const controller = sandbox.AgentComputerUse;
        controller.sync({ id: "chat", agentEnabled: true });
        await Promise.resolve();
        await click({ isTrusted: false });
        assert.equal(await controller.begin("chat", "grant"), false);
        await click({ isTrusted: true });
        assert.equal(await controller.begin("chat", "grant"), true);
        const messages = [{ role: "system", content: "original prompt" }, { role: "user", content: "task" }];
        const initial = controller.prepareRequest(messages, "chat");
        assert.equal(initial.frameId, "frame");
        assert.match(JSON.stringify(initial.messages), /data:image\/png/);
        const toolResult = await controller.execute("chat", { action: "list_windows" });
        assert.equal(toolResult.windows, undefined, "window titles should stay out of persisted tool results");
        const listed = controller.prepareRequest(messages, "chat");
        assert.equal(listed.frameId, "listed");
        assert.match(JSON.stringify(listed.messages), /Test application/);
        assert.equal(controller.execute("chat", { action: "click", x: 10, y: 20 }, initial.frameId).input_status, "not_sent");
        await controller.execute("chat", { action: "observe" });
        assert.doesNotMatch(JSON.stringify(controller.prepareRequest(messages, "chat")), /Test application/);
        assert.doesNotMatch(JSON.stringify(controller.prepareRequest(messages, "chat", { includeImage: false })), /Test application|data:image/);
        const input = controller.execute("chat", { action: "click", x: 10, y: 20 }, initial.frameId);
        assert.equal(requestInput.arguments.frame_id, "frame");
        if (reason === "menu") await click({ isTrusted: true });
        else notifyStop({ id: "grant", reason });
        completeInput({ success: true, dataUrl: "data:image/png;base64,AA==", observation: { frame_id: "late" } });
        assert.match((await input).error, /user stopped Computer Use/);
        assert.equal(interrupted, 1);
        const next = controller.prepareRequest(messages, "chat");
        assert.match(next.messages[0].content, /original prompt[\s\S]+The user stopped Computer Use/);
        assert.doesNotMatch(JSON.stringify(next), /data:image\/png|Test application/);
        assert.equal(controller.execute("chat", { action: "observe" }).success, false);
        assert.equal(requests.length, 4);
        controller.finish("chat", "grant");
        assert.equal(controller.prepareRequest(messages, "chat").messages, messages);
    }
});
