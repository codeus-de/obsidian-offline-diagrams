import { TFile } from "obsidian";

/**
 * Supported diagram file formats.
 *
 * - `svg`:    `*.drawio.svg` – an SVG image with the diagram XML embedded (recommended:
 *             renders natively in Obsidian, Git hosting, VS Code, ...)
 * - `png`:    `*.drawio.png` – a PNG image with the diagram XML embedded
 * - `drawio`: `*.drawio` / `*.dio` – plain draw.io XML
 */
export type DiagramFormat = "svg" | "png" | "drawio";

export const FORMAT_SUFFIX: Record<DiagramFormat, string> = {
	svg: ".drawio.svg",
	png: ".drawio.png",
	drawio: ".drawio",
};

export function detectFormat(file: TFile | null | undefined): DiagramFormat | null {
	if (!file) return null;
	const name = file.name.toLowerCase();
	if (name.endsWith(".drawio.svg") || name.endsWith(".dio.svg")) return "svg";
	if (name.endsWith(".drawio.png") || name.endsWith(".dio.png")) return "png";
	if (file.extension === "drawio" || file.extension === "dio") return "drawio";
	return null;
}

export function isDiagramPath(path: string): boolean {
	const p = path.toLowerCase().split("#")[0].split("|")[0];
	return /\.(drawio|dio)(\.(svg|png))?$/.test(p);
}

/** Display name without the `.drawio.svg` / `.drawio` suffix. */
export function diagramBaseName(file: TFile): string {
	return file.name.replace(/\.(drawio|dio)(\.(svg|png))?$/i, "");
}

export const EMPTY_DIAGRAM_XML =
	'<mxfile><diagram name="Page-1" id="page-1"><mxGraphModel><root>' +
	'<mxCell id="0"/><mxCell id="1" parent="0"/>' +
	"</root></mxGraphModel></diagram></mxfile>";

function escapeAttr(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

/** An (almost) empty SVG that already carries an empty draw.io diagram. */
export function emptySvg(): string {
	return (
		'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ' +
		'version="1.1" width="1px" height="1px" viewBox="-0.5 -0.5 1 1" ' +
		`content="${escapeAttr(EMPTY_DIAGRAM_XML)}"><defs/><g/></svg>`
	);
}

/** 1x1 transparent PNG (draw.io replaces it with a proper image on first save). */
const EMPTY_PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export function emptyPng(): ArrayBuffer {
	return base64ToArrayBuffer(EMPTY_PNG_BASE64);
}

/**
 * Extracts the draw.io XML from a `.drawio.svg` file (stored in the `content`
 * attribute of the root element). Returns null if the SVG carries no diagram.
 */
export function extractXmlFromSvg(svgText: string): string | null {
	if (!svgText.trim()) return null;
	let content: string | null = null;
	try {
		const doc = new DOMParser().parseFromString(svgText, "image/svg+xml");
		content = doc.documentElement?.getAttribute("content") ?? null;
	} catch {
		content = null;
	}
	if (!content) return null;
	if (content.trimStart().startsWith("<")) return content;
	// Older draw.io versions stored the content base64 encoded.
	try {
		const decoded = decodeURIComponent(escape(atob(content)));
		if (decoded.trimStart().startsWith("<")) return decoded;
	} catch {
		// ignore
	}
	return null;
}

/** Inflates a compressed draw.io diagram (base64 → raw deflate → URI-encoded XML). */
async function inflateDiagram(data: string): Promise<string> {
	const bytes = new Uint8Array(base64ToArrayBuffer(data.trim()));
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
	const text = await new Response(stream).text();
	return decodeURIComponent(text);
}

/**
 * Replaces compressed `<diagram>` contents in an mxfile with plain XML, so that the stored
 * diagram is diffable and searchable. Returns the input unchanged if nothing is compressed.
 */
export async function uncompressMxfile(xml: string): Promise<string> {
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	if (doc.getElementsByTagName("parsererror").length) return xml;
	let changed = false;
	for (const diagram of Array.from(doc.getElementsByTagName("diagram"))) {
		if (diagram.getElementsByTagName("mxGraphModel").length) continue;
		const data = diagram.textContent ?? "";
		if (!data.trim()) continue;
		try {
			const modelDoc = new DOMParser().parseFromString(await inflateDiagram(data), "application/xml");
			if (modelDoc.getElementsByTagName("parsererror").length) continue;
			diagram.textContent = "";
			diagram.appendChild(doc.importNode(modelDoc.documentElement, true));
			changed = true;
		} catch {
			// leave this page compressed
		}
	}
	return changed ? new XMLSerializer().serializeToString(doc) : xml;
}

/** Same as {@link uncompressMxfile}, applied to the `content` attribute of a .drawio.svg. */
export async function uncompressSvgContent(svg: string): Promise<string> {
	const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
	const root = doc.documentElement;
	const content = root?.getAttribute("content");
	if (!content || !content.trimStart().startsWith("<")) return svg;
	const plain = await uncompressMxfile(content);
	if (plain === content) return svg;
	root.setAttribute("content", plain);
	return new XMLSerializer().serializeToString(doc);
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes.buffer;
}

/** Decodes a `data:` URI as returned by the draw.io export action. */
export function decodeDataUri(dataUri: string): { mime: string; base64: boolean; payload: string } {
	const m = /^data:([^;,]*)((?:;[^;,]*)*),(.*)$/s.exec(dataUri);
	if (!m) throw new Error("Invalid data URI");
	return { mime: m[1], base64: /;base64/i.test(m[2]), payload: m[3] };
}

export function dataUriToText(dataUri: string): string {
	const { base64, payload } = decodeDataUri(dataUri);
	if (!base64) return decodeURIComponent(payload);
	const bytes = new Uint8Array(base64ToArrayBuffer(payload));
	return new TextDecoder("utf-8").decode(bytes);
}

export function dataUriToArrayBuffer(dataUri: string): ArrayBuffer {
	const { base64, payload } = decodeDataUri(dataUri);
	if (base64) return base64ToArrayBuffer(payload);
	return new TextEncoder().encode(decodeURIComponent(payload)).buffer as ArrayBuffer;
}
