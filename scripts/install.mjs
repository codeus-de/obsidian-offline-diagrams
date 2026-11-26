// Copies the built plugin (dist/<plugin-id>) and the draw.io webapp into a vault.
//
// Usage: node scripts/install.mjs [path/to/vault]     (default: ./test-vault)
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vault = resolve(process.argv[2] ?? join(root, "test-vault"));
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const target = join(vault, ".obsidian", "plugins", manifest.id);
const dist = join(root, "dist", manifest.id);
const webapp = join(root, "webapp");

if (!existsSync(join(dist, "main.js"))) throw new Error("Plugin not built – run `npm run build` first.");
if (!existsSync(join(webapp, "index.html"))) throw new Error("draw.io webapp missing – run `npm run fetch-drawio` first.");

mkdirSync(target, { recursive: true });
for (const f of ["main.js", "manifest.json", "styles.css"]) cpSync(join(dist, f), join(target, f));

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
const targetWebapp = join(target, "webapp");
if (read(join(webapp, ".drawio-version")) !== read(join(targetWebapp, ".drawio-version"))) {
	console.log("Copying draw.io webapp ...");
	rmSync(targetWebapp, { recursive: true, force: true });
	cpSync(webapp, targetWebapp, { recursive: true });
}
console.log(`Installed ${manifest.id} ${manifest.version} into ${target}`);
