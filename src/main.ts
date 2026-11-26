import {
	Editor,
	FileSystemAdapter,
	MarkdownView,
	Platform,
	Menu,
	Notice,
	Plugin,
	TAbstractFile,
	TFile,
	TFolder,
	WorkspaceLeaf,
	getLanguage,
	moment,
	normalizePath,
	setIcon,
} from "obsidian";
import { DEFAULT_SETTINGS, DrawioSettingTab, DrawioSettings } from "./settings";
import { DrawioView, VIEW_TYPE_DRAWIO } from "./view";
import { DiagramFormat, FORMAT_SUFFIX, detectFormat, emptyPng, emptySvg, EMPTY_DIAGRAM_XML, isDiagramPath } from "./formats";
import { WebappServer } from "./server";

/** Fixed port keeps draw.io's own preferences (stored per origin) across restarts. Falls back to a random port. */
const DEFAULT_PORT = 27384;

export default class DrawioPlugin extends Plugin {
	settings: DrawioSettings = DEFAULT_SETTINGS;
	bundledVersion: string | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.bundledVersion = await this.readBundledVersion();

		this.registerView(VIEW_TYPE_DRAWIO, (leaf) => new DrawioView(leaf, this));
		this.registerExtensions(["drawio", "dio"], VIEW_TYPE_DRAWIO);
		this.addSettingTab(new DrawioSettingTab(this.app, this));

		this.addRibbonIcon("shapes", "New diagram", () => void this.createDiagram());

		this.addCommand({
			id: "new-diagram",
			name: "New diagram",
			callback: () => void this.createDiagram(),
		});
		this.addCommand({
			id: "new-diagram-embed",
			name: "New diagram and embed it in the current note",
			editorCallback: (editor, ctx) => void this.createDiagram({ editor, sourcePath: ctx.file?.path }),
		});
		this.addCommand({
			id: "edit-diagram",
			name: "Edit current diagram",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!detectFormat(file)) return false;
				if (!checking && file) void this.openInEditor(file, "same");
				return true;
			},
		});

		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => this.onFileMenu(menu, file)));
		this.registerEvent(this.app.workspace.on("file-open", () => this.redirectImageLeaves()));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.redirectImageLeaves()));

		// Embedded diagrams: an "Edit" button appears on hover; double click works as well
		// (in reading view the first click may open Obsidian's image zoom instead).
		this.registerDomEvent(document, "mouseover", (evt) => this.decorateEmbed(evt));
		this.registerDomEvent(document, "dblclick", (evt) => this.onEmbedDoubleClick(evt), { capture: true });

		this.applyBodyClasses();
	}

	onunload(): void {
		document.body.removeClass("drawio-embed-bg");
		this.server?.stop();
		this.server = null;
	}

	// ---------------------------------------------------------------- settings

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.applyBodyClasses();
	}

	private applyBodyClasses(): void {
		document.body.toggleClass("drawio-embed-bg", this.settings.embedBackground);
	}

	getDrawioConfig(): Record<string, unknown> {
		// Uncompressed XML keeps diagrams diffable in Git and searchable.
		const defaults: Record<string, unknown> = { compressXml: false };
		const raw = this.settings.drawioConfig.trim();
		if (!raw) return defaults;
		try {
			return { ...defaults, ...JSON.parse(raw) };
		} catch (e) {
			new Notice("Offline Diagrams: configuration JSON is invalid and was ignored.");
			return defaults;
		}
	}

	// ---------------------------------------------------------------- editor URL

	private webappPath(file: string): string {
		return normalizePath(`${this.manifest.dir}/webapp/${file}`);
	}

	private async readBundledVersion(): Promise<string | null> {
		try {
			const text = await this.app.vault.adapter.read(this.webappPath(".drawio-version"));
			return text.split("\n")[0].trim() || null;
		} catch {
			return null;
		}
	}

	private isDarkMode(): boolean {
		if (this.settings.darkMode === "dark") return true;
		if (this.settings.darkMode === "light") return false;
		return document.body.hasClass("theme-dark");
	}

	private async editorLanguage(): Promise<string> {
		let lang = "en";
		try {
			lang = getLanguage();
		} catch {
			lang = moment.locale();
		}
		lang = (lang || "en").toLowerCase();
		if (lang === "en") return "en";
		if (this.settings.editorSource === "custom") return lang;
		const candidates = [lang.replace("-", "_"), lang.split("-")[0]];
		for (const c of candidates) {
			if (await this.app.vault.adapter.exists(this.webappPath(`resources/dia_${c}.txt`))) return c;
		}
		return "en";
	}

	private server: WebappServer | null = null;

	/** Base URL of the bundled webapp (served from 127.0.0.1, see server.ts). */
	private async bundledBaseUrl(): Promise<string | null> {
		if (!Platform.isDesktopApp) return null;
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return null;
		if (!(await adapter.exists(this.webappPath("index.html")))) return null;
		if (!this.server) {
			const root = adapter.getFullPath(this.webappPath(""));
			const prefix = "drawio-" + (this.bundledVersion ?? "dev").replace(/[^A-Za-z0-9.]/g, "");
			this.server = new WebappServer(root, prefix, DEFAULT_PORT);
		}
		return this.server.baseUrl();
	}

	/** URL of the draw.io editor in embed mode, or null if it is not available. */
	async getEditorUrl(): Promise<string | null> {
		let base: string;
		if (this.settings.editorSource === "custom") {
			if (!this.settings.customUrl) return null;
			base = this.settings.customUrl.replace(/\?.*$/, "");
		} else {
			let url: string | null;
			try {
				url = await this.bundledBaseUrl();
			} catch (e) {
				console.error("Offline Diagrams: could not start webapp server", e);
				new Notice(`Offline Diagrams: could not start the local editor server: ${(e as Error).message}`);
				return null;
			}
			if (!url) return null;
			base = url + "index.html";
		}

		const params: Record<string, string> = {
			embed: "1",
			proto: "json",
			spin: "1",
			configure: "1",
			libraries: "1",
			noExitBtn: "1",
			noSaveBtn: "1",
			saveAndExit: "0",
			stealth: "1",
			lockdown: "1",
			plugins: "0",
			dark: this.isDarkMode() ? "1" : "0",
			lang: await this.editorLanguage(),
		};
		if (this.settings.uiTheme) params.ui = this.settings.uiTheme;
		const query = Object.entries(params)
			.map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
			.join("&");
		return `${base}?${query}`;
	}

	// ---------------------------------------------------------------- opening

	async openInEditor(file: TFile, target: DrawioSettings["openTarget"] = this.settings.openTarget): Promise<void> {
		const existing = this.app.workspace
			.getLeavesOfType(VIEW_TYPE_DRAWIO)
			.find((l) => (l.view as DrawioView).file === file);
		if (existing) {
			this.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf =
			target === "same"
				? this.app.workspace.getLeaf(false)
				: target === "split"
					? this.app.workspace.getLeaf("split", "vertical")
					: target === "window"
						? this.app.workspace.getLeaf("window")
						: this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TYPE_DRAWIO, state: { file: file.path }, active: true });
	}

	/** Leaves the user explicitly switched to the image viewer (don't redirect them again). */
	private imageLeaves = new WeakSet<WorkspaceLeaf>();

	async openAsImage(leaf: WorkspaceLeaf, file: TFile): Promise<void> {
		if (detectFormat(file) === "drawio") {
			new Notice("Plain .drawio files have no image representation.");
			return;
		}
		this.imageLeaves.add(leaf);
		await leaf.setViewState({ type: "image", state: { file: file.path }, active: true });
	}

	/**
	 * Redirects image views showing a *.drawio.svg / *.drawio.png into the editor.
	 * Called on file-open and active-leaf-change; deferred because the image view may not
	 * have its file assigned yet when the event fires.
	 */
	private redirectImageLeaves(): void {
		if (!this.settings.openImagesInEditor) return;
		window.setTimeout(() => {
			for (const leaf of this.app.workspace.getLeavesOfType("image")) {
				if (this.imageLeaves.has(leaf)) continue;
				const file = (leaf.view as unknown as { file?: TFile }).file;
				const format = detectFormat(file);
				if (!file || (format !== "svg" && format !== "png")) continue;
				void leaf.setViewState({ type: VIEW_TYPE_DRAWIO, state: { file: file.path }, active: true });
			}
		}, 0);
	}

	private onFileMenu(menu: Menu, file: TAbstractFile): void {
		if (file instanceof TFolder) {
			menu.addItem((item) =>
				item
					.setTitle("New diagram")
					.setIcon("shapes")
					.onClick(() => void this.createDiagram({ folder: file }))
			);
			return;
		}
		if (file instanceof TFile && detectFormat(file)) {
			menu.addItem((item) =>
				item
					.setTitle("Edit diagram")
					.setIcon("shapes")
					.onClick(() => void this.openInEditor(file))
			);
		}
	}

	/** Returns the diagram embed element under the event target and its file, if any. */
	private diagramEmbedAt(target: EventTarget | null): { embed: HTMLElement; file: TFile } | null {
		const el = target as HTMLElement | null;
		const embed = el?.closest?.(".internal-embed") as HTMLElement | null;
		const src = embed?.getAttribute("src");
		if (!embed || !src || !isDiagramPath(src)) return null;
		const linkpath = src.split("#")[0].split("|")[0];
		const sourcePath =
			this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path ??
			this.app.workspace.getActiveFile()?.path ??
			"";
		const file = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		return file ? { embed, file } : null;
	}

	private decorateEmbed(evt: MouseEvent): void {
		const hit = this.diagramEmbedAt(evt.target);
		if (!hit || hit.embed.querySelector(":scope > .drawio-edit-button")) return;
		hit.embed.addClass("drawio-embed");
		const btn = hit.embed.createEl("button", {
			cls: "drawio-edit-button clickable-icon",
			attr: { "aria-label": "Edit diagram", type: "button" },
		});
		setIcon(btn, "pencil");
		btn.addEventListener("mousedown", (e) => e.stopPropagation(), true);
		btn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			const current = this.diagramEmbedAt(btn);
			if (current) void this.openInEditor(current.file);
		});
	}

	private onEmbedDoubleClick(evt: MouseEvent): void {
		const hit = this.diagramEmbedAt(evt.target);
		if (!hit) return;
		evt.preventDefault();
		evt.stopPropagation();
		void this.openInEditor(hit.file);
	}

	// ---------------------------------------------------------------- creating

	async createDiagram(opts: { editor?: Editor; sourcePath?: string; folder?: TFolder } = {}): Promise<void> {
		const format: DiagramFormat = this.settings.defaultFormat;
		const name = `Diagram ${moment().format("YYYY-MM-DD HH.mm.ss")}${FORMAT_SUFFIX[format]}`;
		const sourcePath = opts.sourcePath ?? this.app.workspace.getActiveFile()?.path ?? "";

		let path: string;
		if (opts.folder) {
			path = normalizePath(`${opts.folder.path}/${name}`);
		} else if (this.settings.newDiagramFolder) {
			const folder = normalizePath(this.settings.newDiagramFolder);
			if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
			path = normalizePath(`${folder}/${name}`);
		} else {
			path = await this.app.fileManager.getAvailablePathForAttachment(name, sourcePath);
		}

		let file: TFile;
		try {
			if (format === "png") file = await this.app.vault.createBinary(path, emptyPng());
			else file = await this.app.vault.create(path, format === "svg" ? emptySvg() : EMPTY_DIAGRAM_XML);
		} catch (e) {
			new Notice(`Offline Diagrams: could not create ${path}: ${(e as Error).message}`);
			return;
		}

		if (opts.editor) {
			const link = this.app.fileManager.generateMarkdownLink(file, sourcePath);
			opts.editor.replaceSelection(link.startsWith("!") ? link : "!" + link);
		}

		await this.openInEditor(file, opts.editor && this.settings.openTarget === "same" ? "tab" : this.settings.openTarget);
	}
}
