import esbuild from "esbuild";
import builtins from "builtin-modules";
import { copyFileSync, mkdirSync } from "node:fs";

const prod = process.argv[2] === "production";
const outdir = "dist/offline-diagrams";
mkdirSync(outdir, { recursive: true });

const copyStatic = {
	name: "copy-static",
	setup(build) {
		build.onEnd(() => {
			copyFileSync("manifest.json", `${outdir}/manifest.json`);
			copyFileSync("styles.css", `${outdir}/styles.css`);
		});
	},
};

const context = await esbuild.context({
	entryPoints: ["src/main.ts"],
	bundle: true,
	external: [
		"obsidian",
		"electron",
		"@codemirror/autocomplete",
		"@codemirror/collab",
		"@codemirror/commands",
		"@codemirror/language",
		"@codemirror/lint",
		"@codemirror/search",
		"@codemirror/state",
		"@codemirror/view",
		"@lezer/common",
		"@lezer/highlight",
		"@lezer/lr",
		...builtins,
	],
	format: "cjs",
	target: "es2020",
	logLevel: "info",
	sourcemap: prod ? false : "inline",
	treeShaking: true,
	outfile: `${outdir}/main.js`,
	plugins: [copyStatic],
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
