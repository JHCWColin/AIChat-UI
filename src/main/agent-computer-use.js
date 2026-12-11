const { spawn } = require("node:child_process");
const { translate } = require("../renderer/i18n");
const { randomUUID } = require("node:crypto");
const { existsSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { pathToFileURL } = require("node:url");

const rejected = error => ({ success: false, error });
const ACTION_FIELDS = {
    observe: ["display_id"],
    list_windows: [],
    activate_window: ["window_id"],
    zoom: ["x", "y", "to_x", "to_y"],
    move: ["x", "y"],
    click: ["x", "y"],
    double_click: ["x", "y"],
    right_click: ["x", "y"],
    drag: ["x", "y", "to_x", "to_y"],
    press_key: ["keys"],
    type_text: ["text"],
    scroll: ["x", "y", "delta_x", "delta_y"],
    wait_for_change: ["timeout_ms"]
};

class DesktopController {
    #child;
    #pending;
    #closed = false;
    #exit;

    constructor(executable, owner, locale, onStop) {
        this.#child = spawn(executable, [owner.getNativeWindowHandle().readBigInt64LE().toString()], {
            windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
            env: {
                ...process.env,
                AIUI_COMPUTER_USE_BANNER: translate(locale, "AIUI 正在操控你的电脑"),
                AIUI_COMPUTER_USE_STOP: translate(locale, "按 Esc 停止")
            }
        });
        const fail = reason => {
            if (this.#closed) return;
            this.#pending?.finish(rejected("Windows Computer Use stopped. Ask the user to enable it again if needed."));
            onStop(reason);
        };
        this.#exit = new Promise(resolve => this.#child.once("close", () => {
            fail("controller_unavailable");
            resolve();
        }));
        this.#child.once("error", () => fail("controller_unavailable"));
        this.#child.stdin.on("error", () => fail("controller_unavailable"));
        this.#child.stderr.resume();
        const lines = createInterface({ input: this.#child.stdout, crlfDelay: Infinity });
        lines.on("line", line => {
            if (this.#closed) return;
            try {
                const result = JSON.parse(line);
                if (result.event === "stopped") fail(result.reason);
                else this.#pending?.finish(result);
            } catch {
                fail("controller_unavailable");
            }
        });
        this.onTimeout = () => fail("controller_unavailable");
    }

    request(operation) {
        if (this.#closed || this.#pending) return rejected("The Windows controller is unavailable or busy.");
        return new Promise(resolve => {
            const timer = setTimeout(this.onTimeout, 75000);
            const finish = result => {
                clearTimeout(timer);
                this.#pending = undefined;
                resolve(result);
            };
            this.#pending = { finish };
            this.#child.stdin.write(JSON.stringify(operation) + "\n");
        });
    }

    close() {
        if (!this.#closed) {
            this.#closed = true;
            this.#pending?.finish(rejected("Computer Use authorization has been revoked."));
            // EOF is read on a dedicated thread in the native process. It cancels
            // pending observations or input independently of its UI.
            this.#child.stdin.end();
            const timer = setTimeout(() => this.#child.kill(), 2000);
            timer.unref();
            this.#exit.then(() => clearTimeout(timer));
        }
        return this.#exit;
    }
}

function registerAgentComputerUse({ app, ipcMain, getMainWindow, getWorkspace, getLocale }) {
    const supported = process.platform === "win32" && process.arch === "x64" && Number(os.release().split(".")[2]) >= 19041;
    const executable = app.isPackaged
        ? path.join(process.resourcesPath, "computer-use", "AIUIComputerUse.exe")
        : path.resolve(__dirname, "../../.computer-use/AIUIComputerUse.exe");
    const indexURL = pathToFileURL(path.resolve(__dirname, "../index.html")).href;
    let grant;
    let pending;
    let controllerExit = Promise.resolve();

    function trusted(event) {
        const owner = getMainWindow();
        return owner && !owner.isDestroyed() && event.sender === owner.webContents &&
            event.senderFrame && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === indexURL;
    }

    function revoke(chatId, reason) {
        if (pending && (chatId === undefined || pending.chatId === chatId)) pending = undefined;
        if (!grant || (chatId !== undefined && grant.chatId !== chatId)) return;
        const old = grant;
        grant = undefined;
        if (old.controller) controllerExit = old.controller.close();
        if (reason && !old.sender.isDestroyed()) {
            old.sender.send("computer-use:stopped", { id: old.id, reason });
        }
    }

    const available = () => supported && existsSync(executable);
    ipcMain.handle("computer-use:available", event => Boolean(trusted(event) && available()));
    ipcMain.handle("computer-use:authorize", async (event, chatId) => {
        if (!trusted(event) || !available() || typeof chatId !== "string" || !chatId || chatId.length > 200 ||
            !getMainWindow().isFocused() || grant || pending) return null;
        const prompt = { chatId };
        pending = prompt;
        try {
            const binding = await getWorkspace(chatId);
            if (pending !== prompt || !trusted(event) || !binding.bound || !binding.exists) return null;
            if (!getMainWindow().isFocused()) return null;
            grant = { id: randomUUID(), chatId, sender: event.sender, running: false, busy: false };
            return grant.id;
        } finally {
            if (pending === prompt) pending = undefined;
        }
    });
    ipcMain.handle("computer-use:begin", (event, chatId, id) => {
        if (!trusted(event) || !grant || grant.chatId !== chatId || grant.id !== id || grant.running) return false;
        grant.running = true;
        grant.initialObservation = true;
        return true;
    });
    ipcMain.handle("computer-use:finish", (event, chatId, id) => {
        if (!trusted(event) || grant?.chatId !== chatId || grant.id !== id) return;
        grant.running = false;
        if (grant.controller) {
            controllerExit = grant.controller.close();
            grant.controller = null;
        }
    });
    ipcMain.handle("computer-use:revoke", (event, chatId) => {
        if (trusted(event) && typeof chatId === "string") revoke(chatId);
    });

    return {
        bindWindow(window) {
            window.on("hide", () => revoke(undefined, "window_hidden"));
            window.on("closed", () => revoke());
            window.webContents.on("render-process-gone", () => revoke());
            window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
                if (mainFrame && !inPlace) revoke();
            });
        },
        revoke,
        async execute(event, request) {
            const current = grant;
            if (!trusted(event) || !current?.running || request.chatId !== current.chatId || request.computerUseId !== current.id) {
                return rejected("Computer Use is disabled for this session.");
            }
            if (current.busy) return rejected("One Computer Use operation at a time is permitted.");
            const args = request.arguments;
            if (!args || !Object.hasOwn(ACTION_FIELDS, args.action)) return rejected("Unknown Computer Use action.");
            const operation = { action: args.action };
            if (args.action === "observe" && current.initialObservation) {
                operation.passive = true;
                current.initialObservation = false;
            }
            for (const key of [...ACTION_FIELDS[args.action], "frame_id"]) {
                if (!Object.hasOwn(args, key)) continue;
                const value = args[key];
                if (typeof value === "string" && value.length <= 2000 || Number.isSafeInteger(value)) operation[key] = value;
                else return rejected("Invalid Computer Use argument: " + key);
            }
            current.busy = true;
            try {
                if (!current.controller) {
                    if (operation.action !== "observe") return rejected("Start Computer Use with observe.");
                    await controllerExit;
                    if (grant !== current) return rejected("Computer Use authorization has been revoked.");
                    current.controller = new DesktopController(executable, getMainWindow(), getLocale(), reason => {
                        if (grant === current) revoke(current.chatId, reason);
                    });
                }
                const result = await current.controller.request(operation);
                return grant === current ? result : rejected("Computer Use authorization has been revoked.");
            } finally {
                current.busy = false;
            }
        }
    };
}

module.exports = { registerAgentComputerUse };
