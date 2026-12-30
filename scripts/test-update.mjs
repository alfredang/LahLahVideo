// Proves that an installed app updates itself (Mac and Windows). The same file is in LahLah Video and LahLah Drama.
//   node scripts/test-update.mjs old-config > old.json      settings for an older copy that reads updates from this computer
//   npx tauri build --config old.json ...                   build that older copy
//   node scripts/test-update.mjs run <older .app or installer .exe> <newer .app.tar.gz or installer .exe>
// The newer file is the one that goes on the release, with its .sig beside it. Both ways are tried: "Restart to
// update", and simply quitting. Run it on a clean machine: it installs into Applications or the Windows user folder.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const PORT = 8098, OLD = "0.0.1";
const [mode, older, newer] = process.argv.slice(2);
if (mode === "old-config") {
  const updater = { endpoints: [`http://127.0.0.1:${PORT}/latest.json`], dangerousInsecureTransportProtocol: true };
  console.log(JSON.stringify({ version: OLD, bundle: { createUpdaterArtifacts: false }, plugins: { updater } }));
  process.exit(0);
}

const windows = process.platform === "win32";
const conf = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
const version = conf.version;
const program = /^name = "([^"]+)"/m.exec(fs.readFileSync("src-tauri/Cargo.toml", "utf8"))[1];
const folder = process.env.UPDATE_TEST_FOLDER ?? "/Applications"; // Mac only
const app = windows ? path.join(process.env.LOCALAPPDATA, conf.productName) : path.join(folder, `${conf.productName}.app`);
const exe = windows ? path.join(app, `${program}.exe`) : path.join(app, "Contents", "MacOS", program);
const cache = windows ? path.join(process.env.LOCALAPPDATA, conf.identifier) : path.join(os.homedir(), "Library", "Caches", conf.identifier);
const waiting = path.join(cache, "update.package");

const run = (file, ...args) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const attempt = (f, other) => { try { return f(); } catch { return other; } };
const powershell = (command) => run("powershell", "-NoProfile", "-Command", command);
const installed = () => attempt(() => windows ? powershell(`(Get-Item '${exe}').VersionInfo.ProductVersion`) : run("plutil", "-extract", "CFBundleShortVersionString", "raw", path.join(app, "Contents", "Info.plist")), "");
const running = () => attempt(() => windows ? powershell(`(Get-Process | Where-Object { $_.Path -eq '${exe}' }).Id`) : run("pgrep", "-f", `^${exe}`), "").split(/\s+/).filter(Boolean);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(500)) if (await check()) return;
  throw new Error(`Timed out waiting for ${what} (installed "${installed()}", running ${running()})`);
}

const target = `${windows ? "windows" : "darwin"}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
const url = `http://127.0.0.1:${PORT}/package${windows ? ".exe" : ".app.tar.gz"}`;
const manifest = { version, platforms: { [target]: { signature: fs.readFileSync(`${newer}.sig`, "utf8").trim(), url } } };
let spoil = false; // serve a package that is not the one that was signed
const server = http.createServer((request, response) => {
  if (request.url === "/latest.json") return void response.end(JSON.stringify(manifest));
  const bytes = fs.readFileSync(newer);
  if (spoil) bytes[bytes.length - 20] ^= 1;
  response.writeHead(200, { "content-length": bytes.length }).end(bytes);
}).listen(PORT, "127.0.0.1");

const stop = () => running().forEach((id) => attempt(() => windows ? run("taskkill", "/F", "/T", "/PID", id) : process.kill(Number(id), "SIGKILL")));
async function installOld() {
  stop();
  await wait(1500);
  fs.rmSync(waiting, { force: true });
  if (windows) run(path.resolve(older), "/S");
  else {
    fs.rmSync(app, { recursive: true, force: true });
    run("ditto", older, app);
  }
  await until("the older copy", 60, () => installed().startsWith(OLD));
}
const start = (env = {}) => spawn(exe, [], { detached: true, stdio: "ignore", env: { ...process.env, ...env } }).unref();

try {
  // 1. "Restart to update"
  await installOld();
  start({ LAHLAH_UPDATE_NOW: "1" });
  await until("the newer version after a restart", 180, () => installed().startsWith(version));
  await until("the app to open again", 60, () => running().length > 0);
  await wait(4000);
  if (!running().length) throw new Error("The newer version closed again");
  if (!windows) run("codesign", "--verify", "--deep", "--strict", app);
  console.log(`PASS  Restart to update: ${OLD} -> ${installed()}, running again`);

  // 2. Quitting
  await installOld();
  start();
  await until("the download", 180, () => fs.existsSync(waiting) && fs.statSync(waiting).size === fs.statSync(newer).size);
  await wait(2000);
  if (!installed().startsWith(OLD)) throw new Error("The app replaced itself while it was open");
  if (windows) running().forEach((id) => attempt(() => run("taskkill", "/PID", id))); // asks the window to close
  else run("osascript", "-e", `tell application "${app}" to quit`);
  await until("the newer version after quitting", 120, () => installed().startsWith(version));
  await wait(5000);
  if (running().length) throw new Error("The app opened again after the person quit it");
  if (!windows) run("codesign", "--verify", "--deep", "--strict", app);
  console.log(`PASS  Quit: ${OLD} -> ${installed()}, and it stayed closed`);

  // 3. A package that was changed on the way
  spoil = true;
  await installOld();
  start({ LAHLAH_UPDATE_NOW: "1" });
  await wait(30_000);
  if (!installed().startsWith(OLD) || fs.existsSync(waiting)) throw new Error("A changed package was accepted");
  console.log("PASS  A changed package is refused");
  stop();
} catch (e) {
  console.error(`FAIL  ${e.message}`);
  stop();
  process.exitCode = 1;
}
server.close();
server.closeAllConnections();
