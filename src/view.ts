import { FileView, Notice, TFile, WorkspaceLeaf, debounce } from "obsidian";
import type DrawioPlugin from "./main";
import {
	DiagramFormat,
	arrayBufferToBase64,
	dataUriToArrayBuffer,
	dataUriToText,
	detectFormat,
	diagramBaseName,
	extractXmlFromSvg,
	uncompressSvgContent,
} from "./formats";

export const VIEW_TYPE_DRAWIO = "offline-diagrams-editor";

/** Time after the last change before the diagram is written to disk. */
const AUTOSAVE_DELAY_MS = 600;
const EXPORT_TIMEOUT_MS = 15000;

interface DrawioMessage {
	event?: string;
	xml?: string;
	data?: string;
	format?: string;
	message?: { reqId?: number };
	[key: string]: unknown;
}

interface PendingExport {
	resolve: (msg: DrawioMessage) => void;
	reject: (err: Error) => void;
	timer: number;
}

/**
 * Hosts the draw.io editor in an iframe and talks to it via the draw.io embed protocol
 * (https://www.drawio.com/doc/faq/embed-mode).
 */
export class DrawioView extends FileView {
	allowNoFile = false;

	private iframe: HTMLIFrameElement | null = null;
	private format: DiagramFormat = "svg";
	/** Diagram is loaded in the editor and changes may be saved. */
	private editorReady = false;
	/** Latest XML from draw.io that has not been written yet. */
	private pendingXml: string | null = null;
	/** Serializes all writes. */
	private saveChain: Promise<void> = Promise.resolve();
	/** Content we wrote last (text, or base64 for PNG) – used to ignore our own modify events. */
	private lastWritten: string | null = null;
	private exportRequests = new Map<number, PendingExport>();
	private nextReqId = 1;

	private readonly scheduleSave = debounce(() => void this.save(), AUTOSAVE_DELAY_MS, true);

	constructor(leaf: WorkspaceLeaf, private plugin: DrawioPlugin) {
		super(leaf);
		this.navigation = true;
	}

	getViewType(): string {
		return VIEW_TYPE_DRAWIO;
	}

	getDisplayText(): string {
		return this.file ? diagramBaseName(this.file) : "Diagram";
	}

	getIcon(): string {
		return "shapes";
	}

	canAcceptExtension(extension: string): boolean {
		return extension === "drawio" || extension === "dio";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("drawio-view");
		this.registerDomEvent(this.containerEl.win, "message", this.onMessage);

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file === this.file) void this.onExternalModify(file as TFile);
			})
		);

		this.addAction("image", "Open as image", () => {
			if (this.file) void this.plugin.openAsImage(this.leaf, this.file);
		});
	}

	async onClose(): Promise<void> {
		this.destroyEditor();
	}

	async onLoadFile(file: TFile): Promise<void> {
		this.format = detectFormat(file) ?? "drawio";
		this.lastWritten = null;
		await this.createEditor();
	}

	async onUnloadFile(file: TFile): Promise<void> {
		await this.flush();
		this.destroyEditor();
	}

	/** Writes outstanding changes (if any) before the view goes away. */
	async flush(): Promise<void> {
		this.scheduleSave.cancel();
		if (this.pendingXml !== null) await this.save();
		await this.saveChain;
	}

	// ---------------------------------------------------------------- editor lifecycle

	private async createEditor(): Promise<void> {
		this.destroyEditor();
		this.contentEl.empty();

		const url = await this.plugin.getEditorUrl();
		if (!url) {
			const box = this.contentEl.createDiv({ cls: "drawio-error" });
			box.createEl("h3", { text: "Diagram editor not available" });
			box.createEl("p", {
				text:
					"The bundled draw.io editor could not be started. It requires Obsidian desktop and the " +
					"webapp folder inside the plugin folder (webapp/index.html). Reinstall the plugin including " +
					"the webapp folder, or configure a custom draw.io URL in the plugin settings.",
			});
			return;
		}

		this.editorReady = false;
		this.iframe = this.contentEl.createEl("iframe", {
			cls: "drawio-iframe",
			attr: { src: url, frameborder: "0", allow: "clipboard-read; clipboard-write" },
		});
	}

	private destroyEditor(): void {
		this.scheduleSave.cancel();
		for (const [, req] of this.exportRequests) {
			window.clearTimeout(req.timer);
			req.reject(new Error("Editor closed"));
		}
		this.exportRequests.clear();
		this.editorReady = false;
		this.pendingXml = null;
		this.iframe?.remove();
		this.iframe = null;
	}

	private post(msg: Record<string, unknown>): void {
		this.iframe?.contentWindow?.postMessage(JSON.stringify(msg), "*");
	}

	// ---------------------------------------------------------------- protocol

	private onMessage = (evt: MessageEvent): void => {
		if (!this.iframe || evt.source !== this.iframe.contentWindow) return;
		if (typeof evt.data !== "string") return;
		let msg: DrawioMessage;
		try {
			msg = JSON.parse(evt.data);
		} catch {
			return;
		}

		switch (msg.event) {
			case "configure":
				this.post({ action: "configure", config: this.plugin.getDrawioConfig() });
				break;
			case "init":
				void this.sendLoad();
				break;
			case "load":
				this.editorReady = true;
				break;
			case "autosave":
			case "save":
				if (!this.editorReady || typeof msg.xml !== "string") break;
				this.pendingXml = msg.xml;
				if (msg.event === "save") {
					this.scheduleSave.cancel();
					void this.save();
				} else {
					this.scheduleSave();
				}
				break;
			case "export": {
				const id = msg.message?.reqId;
				const req = id !== undefined ? this.exportRequests.get(id) : undefined;
				if (req && id !== undefined) {
					this.exportRequests.delete(id);
					window.clearTimeout(req.timer);
					req.resolve(msg);
				}
				break;
			}
			case "exit":
				this.leaf.detach();
				break;
		}
	};

	private async sendLoad(): Promise<void> {
		const file = this.file;
		if (!file) return;
		const msg: Record<string, unknown> = {
			action: "load",
			autosave: 1,
			saveAndExit: "0",
			noSaveBtn: "1",
			noExitBtn: "1",
			title: diagramBaseName(file),
		};
		try {
			if (this.format === "png") {
				const buf = await this.app.vault.readBinary(file);
				msg.xmlpng = "data:image/png;base64," + arrayBufferToBase64(buf);
			} else {
				const text = await this.app.vault.read(file);
				msg.xml = this.format === "svg" ? extractXmlFromSvg(text) ?? "" : text;
			}
		} catch (e) {
			new Notice(`Offline Diagrams: could not read ${file.path}: ${(e as Error).message}`);
			return;
		}
		this.post(msg);
	}

	private exportFromEditor(format: "xmlsvg" | "xmlpng"): Promise<DrawioMessage> {
		return new Promise((resolve, reject) => {
			const reqId = this.nextReqId++;
			const timer = window.setTimeout(() => {
				this.exportRequests.delete(reqId);
				reject(new Error("Export timed out"));
			}, EXPORT_TIMEOUT_MS);
			this.exportRequests.set(reqId, { resolve, reject, timer });
			this.post({
				action: "export",
				format,
				reqId,
				// Stored images always use the light theme, so they look the same everywhere
				// (Git hosting, other tools). Dark-mode display is handled via CSS.
				theme: "light",
				embedImages: true,
				border: 8,
			});
		});
	}

	// ---------------------------------------------------------------- saving

	private save(): Promise<void> {
		this.saveChain = this.saveChain.then(() => this.writePending()).catch((e) => {
			console.error("Offline Diagrams: save failed", e);
			new Notice(`Offline Diagrams: saving failed: ${(e as Error).message}`);
		});
		return this.saveChain;
	}

	private async writePending(): Promise<void> {
		const xml = this.pendingXml;
		const file = this.file;
		if (xml === null || !file || !this.iframe) return;
		this.pendingXml = null;

		switch (this.format) {
			case "drawio": {
				if (xml === this.lastWritten) return;
				this.lastWritten = xml;
				await this.app.vault.modify(file, xml);
				break;
			}
			case "svg": {
				const res = await this.exportFromEditor("xmlsvg");
				if (typeof res.data !== "string") throw new Error("draw.io returned no SVG data");
				let svg = dataUriToText(res.data);
				// draw.io always compresses the diagram inside exported SVGs; store it readable.
				if (this.plugin.getDrawioConfig().compressXml !== true) svg = await uncompressSvgContent(svg);
				if (svg === this.lastWritten) return;
				this.lastWritten = svg;
				await this.app.vault.modify(file, svg);
				break;
			}
			case "png": {
				const res = await this.exportFromEditor("xmlpng");
				if (typeof res.data !== "string") throw new Error("draw.io returned no PNG data");
				const buf = dataUriToArrayBuffer(res.data);
				const b64 = arrayBufferToBase64(buf);
				if (b64 === this.lastWritten) return;
				this.lastWritten = b64;
				await this.app.vault.modifyBinary(file, buf);
				break;
			}
		}
	}

	/** Reloads the diagram if the file was changed by someone else (sync, git, other editor). */
	private async onExternalModify(file: TFile): Promise<void> {
		if (!this.editorReady) return;
		let current: string;
		if (this.format === "png") current = arrayBufferToBase64(await this.app.vault.readBinary(file));
		else current = await this.app.vault.read(file);
		if (current === this.lastWritten) return;

		if (this.pendingXml !== null) {
			new Notice(`Offline Diagrams: ${file.name} was changed outside the editor. Your unsaved changes win.`);
			return;
		}
		this.lastWritten = current;
		this.editorReady = false;
		await this.sendLoad();
	}
}
