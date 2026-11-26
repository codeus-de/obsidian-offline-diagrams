// Builds a distributable zip: release/<plugin-id>-<version>.zip
// containing the plugin folder (main.js, manifest.json, styles.css, LICENSE,
// THIRD_PARTY_NOTICES.md, webapp/).
// Unzip it into <vault>/.obsidian/plugins/ to install.
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
const dist = join(root, "dist", manifest.id);
const webapp = join(root, "webapp");

const files = {};
const add = (zipPath, absPath) => (files[`${manifest.id}/${zipPath}`] = new Uint8Array(readFileSync(absPath)));

for (const f of ["main.js", "manifest.json", "styles.css"]) add(f, join(dist, f));
// Apache-2.0 text (covers the plugin and the bundled draw.io code) and the third-party notices.
for (const f of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) add(f, join(root, f));

function walk(dir) {
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) walk(p);
		else add("webapp/" + relative(webapp, p).split("\\").join("/"), p);
	}
}
walk(webapp);

const zip = zipSync(files, { level: 6 });
const outDir = join(root, "release");
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `${manifest.id}-${manifest.version}.zip`);
writeFileSync(out, zip);
const sha = createHash("sha256").update(zip).digest("hex");
writeFileSync(out + ".sha256", `${sha}  ${manifest.id}-${manifest.version}.zip\n`);

const drawioVersion = readFileSync(join(webapp, ".drawio-version"), "utf8").split("\n")[0].trim();
const zipName = `${manifest.id}-${manifest.version}.zip`;
writeFileSync(
	join(outDir, "README.md"),
	`# ${manifest.name} ${manifest.version}

Obsidian plugin to create and edit diagrams. The open-source draw.io editor
(version ${drawioVersion}) is bundled and runs fully offline, without an internet connection.

Unofficial integration; not affiliated with or endorsed by draw.io.

Author: ${manifest.author} · Requires Obsidian desktop ${manifest.minAppVersion} or newer

## Installation

1. Unzip \`${zipName}\` into the plugin folder of your vault:
   \`<vault>/.obsidian/plugins/\`
   Afterwards the folder \`<vault>/.obsidian/plugins/${manifest.id}/\` must exist.
2. Restart Obsidian or reload the list under *Settings → Community plugins*.
3. Enable *${manifest.name}*. If Obsidian is in restricted mode, turn it off first.

## Usage

- **New diagram:** shapes icon in the left ribbon, or command palette (Ctrl/Cmd+P) →
  "${manifest.name}: New diagram". "… and embed it in the current note" also embeds the
  diagram in the current note.
- **Edit:** click a \`.drawio.svg\` file, or hover over a diagram in a note and click the pencil.
- **Save:** happens automatically.
- Diagrams are stored as \`.drawio.svg\`: a regular image that contains the editable diagram.
  Embed it like any image: \`![[My diagram.drawio.svg]]\`

## Note for IT departments

For the editor, the plugin starts a small web server that is only reachable locally
(127.0.0.1, port 27384, or a free port as fallback). It serves the bundled editor files only,
read-only. Diagram contents never pass through this server.

## Licenses

The plugin and the bundled draw.io editor are licensed under the Apache License 2.0
(\`${manifest.id}/LICENSE\`). Bundled templates, shapes and third-party libraries carry their own
licenses, see \`${manifest.id}/THIRD_PARTY_NOTICES.md\`.

## Checksum

SHA-256 of \`${zipName}\`:
\`${sha}\`
(also in \`${zipName}.sha256\`)
`
);
console.log(`${out} (${(zip.length / 1024 / 1024).toFixed(1)} MB, ${Object.keys(files).length} files)\nsha256 ${sha}`);
