// End-to-end smoke test: starts an isolated Obsidian instance (own profile under .e2e/)
// with ./test-vault, drives it via the Chrome DevTools protocol and checks that the
// bundled draw.io editor loads, edits are saved and new diagrams can be created.
//
// Usage: node scripts/e2e.mjs [--keep-open]
// Env:   OBSIDIAN_EXE (default: %LOCALAPPDATA%\Programs\Obsidian\Obsidian.exe)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vault = join(root, "test-vault");
const e2eDir = join(root, ".e2e");
const userData = join(e2eDir, "userdata");
const shots = join(e2eDir, "screenshots");
const port = 9333;
const keepOpen = process.argv.includes("--keep-open");
const exe =
	process.env.OBSIDIAN_EXE ?? join(process.env.LOCALAPPDATA ?? "", "Programs", "Obsidian", "Obsidian.exe");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, info = "") {
	results.push({ name, ok });
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  – " + info : ""}`);
}

// Fresh, isolated Obsidian profile that only knows the test vault.
rmSync(userData, { recursive: true, force: true });
mkdirSync(userData, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(
	join(userData, "obsidian.json"),
	JSON.stringify({ vaults: { e2e0000000000001: { path: vault, ts: Date.now(), open: true } } })
);
rmSync(join(vault, ".obsidian", "workspace.json"), { force: true });
// The test edits this file; it is restored at the end.
const sampleFile = join(vault, "Example.drawio.svg");
const sampleOriginal = readFileSync(sampleFile);

const proc = spawn(exe, [`--user-data-dir=${userData}`, `--remote-debugging-port=${port}`], {
	stdio: "ignore",
	detached: false,
});

let browser;
for (let i = 0; i < 60 && !browser; i++) {
	try {
		browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null });
	} catch {
		await sleep(500);
	}
}
if (!browser) throw new Error("Could not connect to Obsidian (remote debugging)");

async function findPage() {
	for (let i = 0; i < 60; i++) {
		for (const p of await browser.pages()) {
			if (p.url().startsWith("app://obsidian.md/index.html")) return p;
		}
		await sleep(500);
	}
	throw new Error("Obsidian vault window not found");
}

const page = await findPage();
page.on("console", (m) => {
	if (m.type() === "error") console.log("  [console.error]", m.text());
});
await page.waitForFunction(() => window.app?.workspace?.layoutReady, { timeout: 30000 });

// First start of a vault with community plugins asks whether to trust the author.
await sleep(1000);
await page.evaluate(() => {
	const btn = [...document.querySelectorAll(".modal button")].find((b) => /trust|vertrau/i.test(b.textContent ?? ""));
	btn?.click();
});
await page.waitForFunction(() => window.app.plugins.plugins["offline-diagrams"] != null, { timeout: 20000 }).catch(() => {});
check(
	"plugin loaded",
	await page.evaluate(() => window.app.plugins.plugins["offline-diagrams"] != null)
);
await page.evaluate(() => document.querySelectorAll(".modal-close-button").forEach((b) => b.click()));

const readVault = (path) => page.evaluate((p) => window.app.vault.adapter.read(p), path);

async function drawioFrame(timeout = 30000) {
	const start = Date.now();
	while (Date.now() - start < timeout) {
		for (const f of page.frames()) {
			if (f === page.mainFrame()) continue;
			try {
				if (await f.$(".geDiagramContainer")) return f;
			} catch {
				/* frame detached */
			}
		}
		await sleep(250);
	}
	return null;
}

// 1. Open an existing .drawio.svg → should be redirected into the draw.io editor.
await page.evaluate(() => window.app.workspace.openLinkText("Example.drawio.svg", "", false));
await page.waitForFunction(
	() => window.app.workspace.getLeavesOfType("offline-diagrams-editor").length > 0,
	{ timeout: 10000 }
).catch(() => {});
check(
	".drawio.svg opens in draw.io view",
	await page.evaluate(() => window.app.workspace.activeLeaf?.view?.getViewType() === "offline-diagrams-editor")
);

const t0 = Date.now();
let frame = await drawioFrame();
check("bundled draw.io editor loads", frame != null, frame ? `${Date.now() - t0} ms, ${frame.url().slice(0, 60)}...` : "");
if (frame) {
	await frame.waitForFunction(() => document.querySelector(".geDiagramContainer svg g text, .geDiagramContainer foreignObject") != null, { timeout: 10000 }).catch(() => {});
	const hasText = await frame.evaluate(() => document.querySelector(".geDiagramContainer")?.textContent?.includes("Hello Obsidian"));
	check("existing diagram content is shown", !!hasText);
	await sleep(1000);
	await page.screenshot({ path: join(shots, "1-editor.png") });

	// 2. Edit: select the existing shape and duplicate it (Ctrl+D) – like a real user.
	const before = await readVault("Example.drawio.svg");
	const label = await frame.evaluateHandle(() =>
		[...document.querySelectorAll(".geDiagramContainer div, .geDiagramContainer text")].find(
			(e) => e.textContent?.trim() === "Hello Obsidian" && e.children.length === 0
		)
	);
	const box = label.asElement() ? await label.asElement().boundingBox() : null;
	if (box) {
		// puppeteer returns frame element boxes relative to the main page.
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await sleep(300);
		await page.keyboard.down("Control");
		await page.keyboard.press("d");
		await page.keyboard.up("Control");
	} else {
		console.log("  shape label not found in editor DOM");
	}
	let after = before;
	for (let i = 0; i < 40 && after === before; i++) {
		await sleep(250);
		after = await readVault("Example.drawio.svg");
	}
	check("edit is auto-saved to the file", after !== before);
	const decoded = await page.evaluate((svg) => {
		const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
		return doc.documentElement.getAttribute("content") ?? "";
	}, after);
	const cells = (decoded.match(/vertex="1"/g) ?? []).length;
	check("saved file is a valid .drawio.svg with the new shape", decoded.includes("<mxfile") && cells >= 2, `${cells} shapes`);
	await page.screenshot({ path: join(shots, "2-edited.png") });
}

// 3. Embed in a note shows the (updated) image.
await page.evaluate(async () => {
	const leaf = window.app.workspace.getLeaf(false);
	await leaf.openFile(window.app.vault.getAbstractFileByPath("Welcome.md"), { state: { mode: "preview" } });
});
await sleep(1500);
const embedOk = await page.evaluate(() => {
	const img = document.querySelector('.workspace-leaf.mod-active .internal-embed[src="Example.drawio.svg"] img');
	return img != null && img.naturalWidth > 0;
});
check("diagram renders as image embed in a note", embedOk);
await page.screenshot({ path: join(shots, "3-embed.png") });

// 4. Hover over the embed shows an edit button that opens the editor.
const embedEl = await page.$('.workspace-leaf.mod-active .markdown-reading-view .internal-embed[src="Example.drawio.svg"] img');
if (embedEl) {
	await embedEl.hover();
	await sleep(300);
	const btn = await page.$('.workspace-leaf.mod-active .markdown-reading-view .internal-embed[src="Example.drawio.svg"] .drawio-edit-button');
	check("edit button appears on hover", btn != null);
	if (btn) {
		await btn.click();
		await sleep(1500);
	}
} else {
	check("edit button appears on hover", false, "embed not found");
}
check(
	"edit button opens editor",
	await page.evaluate(() =>
		window.app.workspace.getLeavesOfType("offline-diagrams-editor").some((l) => l.view.file?.path === "Example.drawio.svg")
	)
);
await page.screenshot({ path: join(shots, "3b-edit-from-embed.png") });

// 5. New diagram command.
const filesBefore = await page.evaluate(() => window.app.vault.getFiles().map((f) => f.path));
await page.evaluate(() => window.app.commands.executeCommandById("offline-diagrams:new-diagram"));
await sleep(1500);
const created = (await page.evaluate(() => window.app.vault.getFiles().map((f) => f.path))).filter(
	(p) => !filesBefore.includes(p)
);
check("new diagram command creates a .drawio.svg", created.length === 1 && created[0].endsWith(".drawio.svg"), created.join(", "));
frame = await drawioFrame();
check("new diagram opens in editor", frame != null);
if (frame) {
	await sleep(1000);
	await page.screenshot({ path: join(shots, "4-new.png") });
}

// 6. Network: the editor must not have contacted any remote host.
const remote = await page.evaluate(() =>
	performance
		.getEntriesByType("resource")
		.map((e) => e.name)
		.filter((u) => /^https?:/.test(u))
);
let frameRemote = [];
if (frame) {
	frameRemote = await frame.evaluate(() =>
		performance
			.getEntriesByType("resource")
			.map((e) => e.name)
			.filter((u) => /^https?:/.test(u) && !u.startsWith("http://127.0.0.1:"))
	);
}
check("draw.io made no remote requests", frameRemote.length === 0, frameRemote.slice(0, 5).join(" "));
if (remote.length) console.log("  (Obsidian itself requested:", remote.slice(0, 3).join(" "), ")");

// Clean up created files so the test vault stays stable.
for (const p of created) await page.evaluate((path) => window.app.vault.adapter.remove(path), p);

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${shots}`);

if (!keepOpen) {
	await browser.close().catch(() => {});
	proc.kill();
	await sleep(500);
	writeFileSync(sampleFile, sampleOriginal);
} else {
	console.log("Obsidian stays open for manual testing (isolated profile). Close it when done.");
}
process.exit(failed ? 1 : 0);
