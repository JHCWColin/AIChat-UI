const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

if (process.platform === "win32") {
    const root = path.resolve(__dirname, "..");
    const source = path.join(root, "src", "native", "computer-use");
    const output = path.join(root, ".computer-use", "AIUIComputerUse.exe");
    const sources = fs.readdirSync(source).filter(file => file.endsWith(".cs")).sort().map(file => path.join(source, file));
    const compiler = path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    fs.mkdirSync(path.dirname(output), { recursive: true });
    execFileSync(compiler, ["/nologo", "/optimize+", "/platform:x64", "/codepage:65001", `/out:${output}`,
        "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll", "/r:System.Web.Extensions.dll", ...sources],
    { windowsHide: true, stdio: "inherit" });
}
