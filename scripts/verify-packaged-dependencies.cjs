const path = require("node:path");
const fs = require("node:fs");
const asar = require("@electron/asar");
const { runtimeExecutablePaths } = require("../src/main/agent-runtime");

module.exports = function verifyPackagedDependencies({ appOutDir, packager, electronPlatformName }) {
    const resources = packager.getResourcesDir(appOutDir);
    const windows = electronPlatformName === "win32";
    const computerUseDir = path.join(resources, "computer-use");
    if (windows) {
        fs.accessSync(path.join(computerUseDir, "AIUIComputerUse.exe"));
    } else if (fs.existsSync(computerUseDir)) {
        throw new Error(`Unexpected Computer Use native resources in the ${electronPlatformName} build.`);
    }
    const archive = path.join(resources, "app.asar");
    const files = new Set(asar.listPackage(archive).map(file => file.replaceAll("\\", "/")));
    for (const file of ["/src/main/agent-computer-use.js", "/src/renderer/agent-computer-use.js"]) {
        if (files.has(file) !== windows) {
            throw new Error(`Computer Use file ${file} must be packaged only on Windows (${electronPlatformName}).`);
        }
    }
    const html = asar.extractFile(archive, "src/index.html").toString("utf8");
    if (/\bid=["'](?:computer-use-entry-btn|agent-computer-use-modal)["']/.test(html)) {
        throw new Error("Computer Use controls must be created by the Windows renderer module.");
    }
    const { dependencies = {} } = JSON.parse(asar.extractFile(archive, "package.json").toString("utf8"));
    const missing = Object.keys(dependencies).filter(name => !files.has(`/node_modules/${name}/package.json`));
    if (missing.length) {
        throw new Error(`Missing runtime dependencies in app.asar: ${missing.join(", ")}. Run npm ci before building.`);
    }
    const runtime = path.join(resources, "agent-runtime");
    const executables = Object.values(runtimeExecutablePaths(runtime, electronPlatformName));
    for (const file of executables) fs.accessSync(file, electronPlatformName === "win32" ? fs.constants.R_OK : fs.constants.X_OK);
    const notices = path.join(runtime, "THIRD-PARTY-NOTICES.txt");
    if (!fs.statSync(notices, { throwIfNoEntry: false })?.isFile()) {
        throw new Error("Missing bundled Agent runtime notices.");
    }
};
