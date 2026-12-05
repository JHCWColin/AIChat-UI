const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { Arch } = require("builder-util");

module.exports = function prepareAgentRuntimeBeforePack({ electronPlatformName, arch }) {
    const targets = { win32: Arch.x64, darwin: Arch.arm64, linux: Arch.x64 };
    if (!Object.hasOwn(targets, electronPlatformName) || arch !== targets[electronPlatformName] ||
        process.platform !== electronPlatformName || process.arch !== Arch[arch]) {
        throw new Error(`The bundled Agent runtime needs a native build host for ${electronPlatformName}-${Arch[arch]}.`);
    }
    const script = electronPlatformName === "win32" ? "prepare-agent-runtime.cjs" : "prepare-agent-runtime-posix.cjs";
    execFileSync(process.execPath, [path.join(__dirname, script)], { stdio: "inherit" });
};
