import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type DrawioPlugin from "./main";
import type { DiagramFormat } from "./formats";

export type EditorSource = "bundled" | "custom";
export type OpenTarget = "tab" | "split" | "window" | "same";

export interface DrawioSettings {
	/** Where the draw.io editor is loaded from. */
	editorSource: EditorSource;
	/** Base URL of a self-hosted draw.io (only for editorSource = custom). */
	customUrl: string;
	/** File format for new diagrams. */
	defaultFormat: DiagramFormat;
	/** Folder for new diagrams; empty = Obsidian attachment settings. */
	newDiagramFolder: string;
	/** Open *.drawio.svg / *.drawio.png in the editor instead of the image viewer. */
	openImagesInEditor: boolean;
	/** Where diagrams are opened from an embed (double click) or after creation. */
	openTarget: OpenTarget;
	/** draw.io UI theme ("" = draw.io default). */
	uiTheme: string;
	/** draw.io dark mode. */
	darkMode: "obsidian" | "light" | "dark";
	/** Light background behind diagram embeds in dark themes. */
	embedBackground: boolean;
	/** draw.io configuration JSON (https://www.drawio.com/doc/faq/configure-diagram-editor). */
	drawioConfig: string;
}

export const DEFAULT_SETTINGS: DrawioSettings = {
	editorSource: "bundled",
	customUrl: "",
	defaultFormat: "svg",
	newDiagramFolder: "",
	openImagesInEditor: true,
	openTarget: "tab",
	uiTheme: "",
	darkMode: "obsidian",
	embedBackground: true,
	drawioConfig: "",
};

export class DrawioSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: DrawioPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl).setName("Editor").setHeading();

		new Setting(containerEl)
			.setName("Editor source")
			.setDesc(
				"Bundled: the open-source draw.io editor shipped with this plugin, fully offline. " +
					"Custom: a self-hosted draw.io instance."
			)
			.addDropdown((d) =>
				d
					.addOption("bundled", `Bundled (offline${this.plugin.bundledVersion ? ", v" + this.plugin.bundledVersion : ""})`)
					.addOption("custom", "Custom URL")
					.setValue(s.editorSource)
					.onChange(async (v) => {
						s.editorSource = v as EditorSource;
						await this.plugin.saveSettings();
						this.display();
					})
			);

		if (s.editorSource === "custom") {
			new Setting(containerEl)
				.setName("Custom draw.io URL")
				.setDesc("e.g. https://drawio.intranet.example.com/")
				.addText((t) =>
					t
						.setPlaceholder("https://...")
						.setValue(s.customUrl)
						.onChange(async (v) => {
							s.customUrl = v.trim();
							await this.plugin.saveSettings();
						})
				);
		}

		new Setting(containerEl)
			.setName("Theme")
			.addDropdown((d) =>
				d
					.addOption("", "draw.io default")
					.addOption("kennedy", "Classic (Kennedy)")
					.addOption("min", "Minimal")
					.addOption("atlas", "Atlas")
					.addOption("simple", "Simple")
					.addOption("sketch", "Sketch")
					.setValue(s.uiTheme)
					.onChange(async (v) => {
						s.uiTheme = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Dark mode")
			.addDropdown((d) =>
				d
					.addOption("obsidian", "Follow Obsidian")
					.addOption("light", "Always light")
					.addOption("dark", "Always dark")
					.setValue(s.darkMode)
					.onChange(async (v) => {
						s.darkMode = v as DrawioSettings["darkMode"];
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Editor configuration (JSON)")
			.setDesc(
				"Optional draw.io configuration, passed to the editor on start, e.g. company colors, fonts or default libraries. " +
					"See drawio.com/doc/faq/configure-diagram-editor."
			)
			.addTextArea((t) => {
				t.inputEl.rows = 6;
				t.inputEl.addClass("drawio-settings-json");
				t.setPlaceholder('{\n  "defaultLibraries": "general;uml;er",\n  "customColorSchemes": []\n}')
					.setValue(s.drawioConfig)
					.onChange(async (v) => {
						s.drawioConfig = v;
						await this.plugin.saveSettings();
					});
				t.inputEl.addEventListener("blur", () => {
					if (s.drawioConfig.trim()) {
						try {
							JSON.parse(s.drawioConfig);
						} catch (e) {
							new Notice("Offline Diagrams: editor configuration is not valid JSON: " + (e as Error).message);
						}
					}
				});
			});

		new Setting(containerEl).setName("Files").setHeading();

		new Setting(containerEl)
			.setName("Format for new diagrams")
			.setDesc(".drawio.svg is recommended: it renders as an image everywhere and stays editable.")
			.addDropdown((d) =>
				d
					.addOption("svg", "Editable SVG (.drawio.svg)")
					.addOption("png", "Editable PNG (.drawio.png)")
					.addOption("drawio", "draw.io XML (.drawio)")
					.setValue(s.defaultFormat)
					.onChange(async (v) => {
						s.defaultFormat = v as DiagramFormat;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Folder for new diagrams")
			.setDesc("Leave empty to use Obsidian's attachment settings.")
			.addText((t) =>
				t
					.setPlaceholder("e.g. Diagrams")
					.setValue(s.newDiagramFolder)
					.onChange(async (v) => {
						s.newDiagramFolder = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Open diagram images in the editor")
			.setDesc("Opening a .drawio.svg / .drawio.png file starts the draw.io editor instead of the image viewer.")
			.addToggle((t) =>
				t.setValue(s.openImagesInEditor).onChange(async (v) => {
					s.openImagesInEditor = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Open diagrams in")
			.setDesc("When editing an embedded diagram (double click) or after creating a new one.")
			.addDropdown((d) =>
				d
					.addOption("tab", "New tab")
					.addOption("split", "Split pane")
					.addOption("window", "New window")
					.addOption("same", "Current tab")
					.setValue(s.openTarget)
					.onChange(async (v) => {
						s.openTarget = v as OpenTarget;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Light background for embedded diagrams")
			.setDesc("Shows embedded diagrams on a white background in dark themes, so black lines stay readable.")
			.addToggle((t) =>
				t.setValue(s.embedBackground).onChange(async (v) => {
					s.embedBackground = v;
					await this.plugin.saveSettings();
				})
			);
	}
}
