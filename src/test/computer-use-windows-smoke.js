"use strict";

// Requires the interactive Windows desktop. The test model listens on loopback.
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { app, BrowserWindow, nativeImage } = require("electron");

if (process.platform !== "win32") {
    console.log("Computer Use desktop test requires Windows.");
    app.exit(0);
} else {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "aiui-computer-use-"));
    const workspace = path.join(profile, "workspace");
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(profile, "agent-workspaces.json"), JSON.stringify({ desktop: workspace }));
    app.setPath("userData", profile);
    app.disableHardwareAcceleration();
    require("../main/main");

    const turns = [];
    const model = http.createServer(async (request, response) => {
        response.setHeader("access-control-allow-origin", "*");
        response.setHeader("access-control-allow-headers", "*");
        response.setHeader("access-control-allow-methods", "POST, OPTIONS");
        if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
        const buffers = [];
        for await (const chunk of request) buffers.push(chunk);
        const body = JSON.parse(Buffer.concat(buffers));
        function complete(output) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ status: "completed", output }));
        }
        turns.push({ body, reply(text) {
            complete([{
                type: "message", role: "assistant", content: [{ type: "output_text", text }]
            }]);
        }, call(name, args) {
            complete([{ type: "function_call", call_id: "fixture-call-" + turns.length, name, arguments: JSON.stringify(args) }]);
        } });
    });
    model.listen(0, "127.0.0.1");
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(check, label) {
        const deadline = Date.now() + 14000;
        do {
            const value = await check();
            if (value) return value;
            await delay(60);
        } while (Date.now() < deadline);
        throw new Error("Timed out waiting for " + label);
    }

    function startFixture() {
        const framework = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework64", "v4.0.30319");
        const exe = path.join(profile, "DesktopFixture.exe");
        execFileSync(path.join(framework, "csc.exe"), ["/nologo", "/codepage:65001", "/platform:x64", `/out:${exe}`,
            "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", "/r:System.Web.Extensions.dll",
            path.join(__dirname, "computer-use-desktop-fixture.cs"),
            path.join(__dirname, "../native/computer-use/Win32.cs")], { windowsHide: true, stdio: "inherit" });
        const child = spawn(exe, { windowsHide: true, stdio: ["pipe", "pipe", "inherit"] });
        const lines = readline.createInterface({ input: child.stdout });
        return {
            send(action, extra) {
                return new Promise((resolve, reject) => {
                    lines.once("line", line => {
                        const value = JSON.parse(line);
                        if (value?.error) reject(new Error(value.error));
                        else resolve(value);
                    });
                    child.stdin.write(JSON.stringify({ action, ...extra }) + "\n");
                });
            },
            close() { child.stdin.end(); }
        };
    }

    const operation = args => JSON.stringify({ tool_call: { name: "computer_use", arguments: args } });
    const prompt = "Computer Use for this Agent session";
    const suffix = turn => turn.body.input.at(-1).content;
    const marker = "[Computer Use observation]\n";
    function observation(turn) {
        const parts = suffix(turn);
        assert.equal(turn.body.input.flatMap(message => message.content).filter(part => part.type === "input_image").length, 1);
        assert.equal(turn.body.instructions.split(prompt).length, 2, "the desktop instructions are in the system prompt");
        assert.ok(parts[0].text.startsWith(marker));
        const result = JSON.parse(parts[0].text.slice(marker.length));
        assert.ok(result.observation);
        assert.equal(result.observation.frame_id, undefined, "the renderer owns frame binding");
        assert.match(parts[1].image_url, /^data:image\/(jpeg|png);base64,/);
        return { ...result, ...result.observation, image: nativeImage.createFromDataURL(parts[1].image_url) };
    }

    let fixture;
    let phase = "startup";
    const watchdog = setTimeout(() => {
        console.error("Computer Use smoke test timed out at", phase);
        fixture?.close();
        app.exit(1);
    }, 120000);
    app.whenReady().then(async () => {
        try {
            const win = await until(() => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith("/index.html")), "main window");
            const evaluate = (fn, ...args) => win.webContents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
            await until(() => evaluate(() => Boolean(window.AgentComputerUse && window.sendMessage)), "Computer Use UI");
            assert.equal(await evaluate(() => getComputedStyle(document.getElementById("computer-use-entry-btn")).display), "none");
            assert.equal(await evaluate(() => window.electronAPI.computerUse.available()), true);
            await until(() => model.address(), "test model listener");
            await evaluate((url, workspace) => {
                settingStorage.setItem("api_key", "desktop-smoke");
                settingStorage.setItem("base_url", url);
                localStorage.setItem("request_endpoint", "/responses");
                localStorage.setItem("auto_update", "false");
                I18N.setLocale("en");
                window.electronAPI.computerUse.onStop(value => { window.smokeStopReason = value.reason; });
                chats.unshift({ id: "desktop", title: "Desktop test", agentEnabled: true, agentWorkspace: workspace,
                    agentSystemPrompt: "Preserve the existing system prompt.", messages: [], agentAutoCompactionPromptShown: true });
                switchChat("desktop");
            }, `http://127.0.0.1:${model.address().port}`, workspace);

            fixture = startFixture();
            let round = 0;
            const next = () => { const index = round++; return until(() => turns[index], "model request " + index); };
            const send = text => evaluate(value => { document.getElementById("user-input").value = value; void sendMessage(); }, text);
            const waitForAgent = () => until(() => evaluate(() => !window.isAgentTaskRunning()), "Agent completion");
            const button = (pid, name, click = true) => until(() => fixture.send("button", { pid, name, click }), "native button " + name);
            async function clickPageElement(selector) {
                const point = await until(() => evaluate(value => {
                    const element = document.querySelector(value);
                    if (!element || element.offsetParent === null) return null;
                    const bounds = element.getBoundingClientRect();
                    return { x: Math.floor(bounds.x + bounds.width / 2), y: Math.floor(bounds.y + bounds.height / 2) };
                }, selector), "visible page element " + selector);
                const zoom = win.webContents.getZoomFactor();
                const x = Math.round(point.x * zoom), y = Math.round(point.y * zoom);
                win.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
                win.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
            }
            async function authorize() {
                if (await evaluate(() => document.getElementById("computer-use-entry-btn").getAttribute("aria-pressed") === "true")) return;
                await fixture.send("hide");
                win.show();
                win.focus();
                await until(() => win.isFocused(), "focused AIUI window");
                await evaluate(() => {
                    window.smokeClick = null;
                    document.getElementById("computer-use-entry-btn").addEventListener("click", event => {
                        window.smokeClick = { trusted: event.isTrusted };
                    }, { once: true });
                });
                const point = await until(() => evaluate(() => {
                    const menu = document.getElementById("attach-menu");
                    if (!menu.classList.contains("visible")) { toggleAttachMenu(); return null; }
                    const button = document.getElementById("computer-use-entry-btn");
                    if (button.disabled) return null;
                    const rect = button.getBoundingClientRect();
                    const x = Math.floor(rect.x + 25), y = Math.floor(rect.y + rect.height / 2);
                    if (button.contains(document.elementFromPoint(x, y))) return { x, y };
                    button.scrollIntoView({ block: "nearest" });
                    return null;
                }), "visible Computer Use menu item");
                const zoom = win.webContents.getZoomFactor();
                const x = Math.round(point.x * zoom), y = Math.round(point.y * zoom);
                win.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
                win.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
                await until(() => evaluate(() => window.smokeClick?.trusted), "trusted menu click");
                await until(() => evaluate(() => document.getElementById("agent-computer-use-modal").classList.contains("modal-active")), "animated Computer Use confirmation");
                await clickPageElement("#agent-computer-use-modal .agent-computer-use-allow");
                await until(() => evaluate(() => document.getElementById("computer-use-entry-btn").getAttribute("aria-pressed") === "true"), "grant");
            }

            async function startDesktop() {
                await authorize();
                await fixture.send("show");
                await fixture.send("focus_fixture");
                await fixture.send("move");
                await send("Operate the desktop test window");
                const first = await next();
                assert.ok(first.body.instructions.startsWith(originalInstructions));
                assert.equal(observation(first).action, "observe", "the first request has an initial screenshot");
                return first;
            }

            phase = "disabled";
            const forged = await evaluate(() => window.electronAPI.executeAgentTool({ chatId: "desktop", name: "computer_use",
                computerUseId: "invalid", arguments: { action: "observe" } }));
            assert.equal(forged.success, false);
            await send("Try calling the ungranted tool");
            const disabled = await next();
            const originalInstructions = disabled.body.instructions;
            assert.ok(!disabled.body.instructions.includes(prompt));
            disabled.reply(operation({ action: "observe" }));
            const denied = await next();
            assert.ok(denied.body.input.some(message => message.content.some(part => part.text?.includes("disabled for this session"))));
            denied.reply("Disabled verified.");
            await waitForAgent();

            phase = "capture and desktop operations";
            let turn = await startDesktop();
            const firstFrame = observation(turn);
            assert.equal(firstFrame.image.getSize().width, firstFrame.width);
            const imageBytes = firstFrame.image.toBitmap();
            for (const [x, y] of [[1, 1], [Math.floor(firstFrame.width / 2), 18], [100, 100]]) {
                const index = (y * firstFrame.width + x) * 4;
                assert.ok(Math.abs(imageBytes[index] - 122) < 12 && Math.abs(imageBytes[index + 1] - 64) < 12 &&
                    Math.abs(imageBytes[index + 2] - 26) < 12,
                `the screenshot exposes the test desktop beneath the overlay (${x},${y}: ${[...imageBytes.subarray(index, index + 4)]})`);
            }
            const fixtureSize = await fixture.send("state");
            const point = (frame, x, y) => ({
                x: Math.floor(x * frame.width / fixtureSize.width),
                y: Math.floor(y * frame.height / fixtureSize.height)
            });
            phase = "reject batched desktop input";
            const unwantedClick = operation({ action: "click", ...point(firstFrame, 150, 175) });
            turn.reply(unwantedClick + "\n" + unwantedClick);
            turn = await next();
            assert.equal((await fixture.send("state")).left, fixtureSize.left);
            assert.ok(turn.body.input.some(message => message.content.some(part => part.text?.includes("must contain exactly one tool call"))));

            const perform = async (action, args = () => ({})) => {
                phase = "desktop action " + action;
                const frame = observation(turn);
                const parameters = args(frame);
                if (action === "zoom") turn.call("zoom", parameters);
                else if (action === "type_text") turn.call("tool_call", { name: "computer_use", arguments: { action, ...parameters } });
                else turn.reply(operation({ action, ...parameters }));
                turn = await next();
                const result = observation(turn);
                assert.equal(result.success, true, result.error);
                assert.equal(result.action, action);
                assert.equal(result.screenshot_after, action);
                if (!["observe", "zoom", "wait_for_change", "list_windows"].includes(action)) assert.equal(result.input_status, "sent");
                return result;
            };
            await fixture.send("focus_window", { handle: win.getNativeWindowHandle().readBigInt64LE().toString() });
            await fixture.send("hide");
            await until(async () => (await fixture.send("state")).foregroundPid === process.pid, "AIUI in front after the initial screenshot");
            const aiui = await perform("list_windows");
            assert.equal(aiui.foreground_is_aiui, true, "The fresh desktop capture identifies the foreground AIUI process");
            await fixture.send("show");
            await fixture.send("focus_fixture");
            const windows = await perform("list_windows");
            const target = windows.windows.find(window => window.title === "AIUI Computer Use test target");
            assert.ok(target, "the desktop fixture is discoverable");
            assert.equal(windows.foreground_title, target.title);
            assert.equal(windows.foreground_is_aiui, false);
            assert.equal(target.foreground, true);
            const activePixels = windows.image.toBitmap();
            for (const [x, y] of [[4, 4], [Math.floor(windows.width / 2), 35]]) {
                const offset = (y * windows.width + x) * 4;
                assert.ok(Math.abs(activePixels[offset] - 122) < 12,
                    "The indicator must expose the fixture pixels in active captures");
            }
            const activated = await perform("activate_window", () => ({ window_id: target.window_id }));
            assert.equal(activated.view, "window");
            assert.equal(activated.windows, undefined);
            assert.equal((await perform("observe")).view, "display");
            const zoomed = await perform("zoom", frame => {
                const end = point(frame, 310, 360);
                return { ...point(frame, 110, 160), to_x: end.x, to_y: end.y };
            });
            assert.equal(zoomed.view, "region");
            assert.ok(zoomed.width < firstFrame.width && zoomed.height < firstFrame.height);
            const zoomedMove = await perform("move", () => ({ x: 75, y: 40, frame_id: "model-supplied-id" }));
            assert.equal(zoomedMove.view, "region");
            const zoomedCursor = await fixture.send("state");
            assert.ok(Math.abs(zoomedCursor.cursorX - zoomedCursor.x - 185) <= 3 && Math.abs(zoomedCursor.cursorY - zoomedCursor.y - 200) <= 3);
            assert.equal((await perform("observe")).view, "display");

            await perform("move", frame => point(frame, 150, 180));
            const cursor = await fixture.send("state");
            assert.ok(Math.abs(cursor.cursorX - cursor.x - 150) <= 2 && Math.abs(cursor.cursorY - cursor.y - 180) <= 2);
            await perform("click", frame => point(frame, 150, 175));
            await perform("double_click", frame => point(frame, 200, 190));
            assert.equal((await perform("right_click", frame => point(frame, 230, 200))).native_menu_active, false);
            assert.equal((await perform("right_click", frame => point(frame, 65, 90))).native_menu_active, true);
            assert.equal((await perform("press_key", () => ({ keys: "Escape" }))).native_menu_active, false);
            await perform("drag", frame => {
                const to = point(frame, 420, 210);
                return { ...point(frame, 220, 210), to_x: to.x, to_y: to.y };
            });
            await perform("click", frame => point(frame, 350, 310));
            await perform("press_key", () => ({ keys: "Ctrl+A" }));
            await perform("type_text", () => ({ text: "AIUI 中文 Ω🙂" }));
            await perform("scroll", frame => ({ ...point(frame, 350, 310), delta_y: 2 }));
            const state = await fixture.send("state");
            assert.equal(state.left, 4);
            assert.equal(state.right, 1);
            assert.equal(state.doubles, 1);
            assert.ok(state.drag > 0 && state.scroll > 0);
            assert.equal(state.text, "AIUI 中文 Ω🙂");
            const colorChange = delay(450).then(() => fixture.send("color"));
            const changed = await perform("wait_for_change", () => ({ timeout_ms: 3500 }));
            await colorChange;
            assert.equal(changed.changed, true);
            turn.reply("Verified physical desktop operations.");
            await waitForAgent();
            assert.equal(await evaluate(() => /data:image\/jpeg|Computer Use for this Agent session/.test(JSON.stringify(chats))), false);
            assert.equal(await evaluate(() => document.getElementById("computer-use-entry-btn").getAttribute("aria-pressed")), "true",
                "the Computer Use grant remains enabled after the Agent task ends");

            phase = "human mouse input";
            turn = await startDesktop();
            const beforeHumanInput = await fixture.send("state");
            await fixture.send("move");
            await fixture.send("click_at", { x: beforeHumanInput.x + 300, y: beforeHumanInput.y + 300 });
            assert.equal(await evaluate(() => window.isAgentTaskRunning()), true, "mouse movement and clicks leave the Agent task running");
            assert.equal(await evaluate(() => document.getElementById("computer-use-entry-btn").getAttribute("aria-pressed")), "true",
                "mouse movement and clicks leave Computer Use enabled");
            turn.reply("Human mouse input left the session active.");
            await waitForAgent();

            phase = "Escape stop";
            turn = await startDesktop();
            turn.reply(operation({ action: "list_windows" }));
            turn = await next();
            assert.ok(observation(turn).windows.some(window => window.title === "AIUI Computer Use test target"));
            await button(0, "Esc to stop", false);
            await fixture.send("escape");
            turn = await next();
            assert.match(turn.body.instructions, /The user stopped Computer Use/);
            assert.equal(turn.body.input.flatMap(message => message.content).some(part => part.type === "input_image"), false);
            assert.equal(await evaluate(() => window.isAgentTaskRunning()), true);
            turn.reply("Desktop access stopped.");
            await waitForAgent();
            assert.equal((await fixture.send("state")).left, state.left);
            assert.equal(await evaluate(() => window.smokeStopReason), "escape");

            phase = "stop button";
            turn = await startDesktop();
            turn.reply(operation({ action: "observe" }));
            turn = await next();
            await button(0, "Esc to stop");
            turn = await next();
            assert.match(turn.body.instructions, /The user stopped Computer Use/);
            turn.reply("Continuing without desktop access.");
            await waitForAgent();
            assert.equal(await evaluate(() => document.getElementById("computer-use-entry-btn").getAttribute("aria-pressed")), "false");
            assert.equal(await evaluate(() => window.smokeStopReason), "stop_button");
            assert.equal((await fixture.send("state")).left, state.left);

            console.log("Computer Use passed with real Windows screenshots, unprompted session actions, persistent grants, human mouse input and emergency stops.");
            app.exit(0);
        } catch (error) {
            console.error(phase, error);
            app.exit(1);
        } finally {
            clearTimeout(watchdog);
            fixture?.close();
            model.closeAllConnections();
            model.close();
        }
    });
}
