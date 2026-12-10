const path = require("node:path");
const fs = require("node:fs");
const asar = require("@electron/asar");
const { runtimeExecutablePaths } = require("../src/main/agent-runtime");

module.exports = function verifyPackagedDependencies({ appOutDir, packager, electronPlatformName }) {
    const resources = packager.getResourcesDir(appOutDir);
    if (electronPlatformName === "win32") fs.accessSync(path.join(resources, "computer-use", "AIUIComputerUse.exe"));
    const archive = path.join(resources, "app.asar");
    const files = new Set(asar.listPackage(archive).map(file => file.replaceAll("\\", "/")));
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
