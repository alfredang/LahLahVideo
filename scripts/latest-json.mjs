// Writes latest.json, the file installed apps read to update themselves. The same file is in LahLah Video and LahLah Drama.
//   node scripts/latest-json.mjs <folder with the release files> <owner/repo> <tag>
// Each package needs its .sig beside it. A missing one stops the release: those computers would never see an update.
import fs from "node:fs";
import path from "node:path";

const [folder, repo, tag] = process.argv.slice(2);
const { version } = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
if (tag !== `v${version}`) throw new Error(`The tag ${tag} is not the app's version ${version}`);
const files = fs.readdirSync(folder);
const platforms = {};
for (const [platform, ending] of [["darwin-aarch64", "_aarch64.app.tar.gz"], ["darwin-x86_64", "_x64.app.tar.gz"], ["windows-x86_64", "_x64-setup.exe"]]) {
  const signed = files.filter((f) => f.endsWith(`${ending}.sig`));
  if (signed.length !== 1) throw new Error(`Expected one signed *${ending}, found ${signed.length}`);
  const file = signed[0].slice(0, -".sig".length);
  if (!files.includes(file)) throw new Error(`${file} is missing`);
  const signature = fs.readFileSync(path.join(folder, signed[0]), "utf8").trim();
  // The app refuses a signature made for another version, so catch that here.
  if (!Buffer.from(signature, "base64").toString().includes(`version:${version}\n`)) throw new Error(`${signed[0]} was not made for ${version}`);
  platforms[platform] = { signature, url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(file)}` };
}
fs.writeFileSync(path.join(folder, "latest.json"), JSON.stringify({ version, notes: `https://github.com/${repo}/releases/tag/${tag}`, pub_date: new Date().toISOString(), platforms }, null, 2));
console.log(`latest.json for ${version}: ${Object.keys(platforms).join(", ")}`);
