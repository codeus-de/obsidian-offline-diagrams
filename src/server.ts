import type { IncomingMessage, Server, ServerResponse } from "http";

/**
 * Minimal static file server for the bundled draw.io webapp.
 *
 * Why a server? Obsidian only allows `app://` resource requests from its own origin
 * (app://obsidian.md). An iframe loaded from an `app://` resource URL therefore cannot load
 * its own scripts. Running draw.io in Obsidian's origin instead would give draw.io (and any
 * diagram-borne XSS) full Node.js access. Serving the files from 127.0.0.1 keeps draw.io in a
 * separate, unprivileged origin; diagram data never touches the server (it is exchanged via
 * postMessage only).
 *
 * Security properties:
 * - binds to 127.0.0.1 only, GET/HEAD only, read-only
 * - serves only files below the webapp folder (no traversal, no dotfiles)
 * - checks the Host header (DNS rebinding)
 */

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
	".xml": "application/xml; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".gif": "image/gif",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".eot": "application/vnd.ms-fontobject",
	".wasm": "application/wasm",
	".md": "text/plain; charset=utf-8",
};

export class WebappServer {
	private server: Server | null = null;
	private port = 0;
	private starting: Promise<number> | null = null;

	constructor(
		private readonly rootDir: string,
		/** URL path prefix, e.g. the draw.io version, so the browser cache is invalidated on updates. */
		private readonly prefix: string,
		private readonly preferredPort: number
	) {}

	/** Starts the server (once) and returns the base URL ending with a slash. */
	async baseUrl(): Promise<string> {
		const port = await this.start();
		return `http://127.0.0.1:${port}/${this.prefix}/`;
	}

	private start(): Promise<number> {
		if (this.server && this.port) return Promise.resolve(this.port);
		if (!this.starting) {
			this.starting = this.listen(this.preferredPort)
				.catch(() => this.listen(0)) // preferred port busy → random free port
				.finally(() => (this.starting = null));
		}
		return this.starting;
	}

	private listen(port: number): Promise<number> {
		// Loaded lazily: Node modules are not available on mobile.
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const http: typeof import("http") = require("http");
		return new Promise((resolve, reject) => {
			const server = http.createServer((req, res) => this.handle(req, res));
			server.once("error", reject);
			server.listen(port, "127.0.0.1", () => {
				const addr = server.address();
				if (!addr || typeof addr === "string") {
					server.close();
					reject(new Error("Could not determine server port"));
					return;
				}
				server.removeListener("error", reject);
				server.on("error", (e) => console.error("Offline Diagrams: webapp server error", e));
				this.server = server;
				this.port = addr.port;
				resolve(addr.port);
			});
		});
	}

	stop(): void {
		this.server?.close();
		this.server = null;
		this.port = 0;
	}

	private handle(req: IncomingMessage, res: ServerResponse): void {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const fs: typeof import("fs") = require("fs");
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const path: typeof import("path") = require("path");

		const fail = (status: number) => {
			res.writeHead(status, { "Content-Type": "text/plain" });
			res.end(String(status));
		};

		if (req.method !== "GET" && req.method !== "HEAD") return fail(405);
		const host = req.headers.host ?? "";
		if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return fail(403);

		let pathname: string;
		try {
			pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
		} catch {
			return fail(400);
		}
		const prefix = `/${this.prefix}/`;
		if (!pathname.startsWith(prefix)) return fail(404);
		let rel = pathname.slice(prefix.length);
		if (rel === "" || rel.endsWith("/")) rel += "index.html";
		if (rel.split("/").some((seg) => seg.startsWith(".") || seg === "")) return fail(404);

		const root = path.resolve(this.rootDir);
		const file = path.resolve(root, rel);
		if (!file.startsWith(root + path.sep)) return fail(403);

		fs.stat(file, (err, stat) => {
			if (err || !stat.isFile()) return fail(404);
			res.writeHead(200, {
				"Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
				"Content-Length": stat.size,
				// URLs contain the draw.io version, so the files can be cached forever.
				"Cache-Control": "public, max-age=31536000, immutable",
				"X-Content-Type-Options": "nosniff",
			});
			if (req.method === "HEAD") return res.end();
			fs.createReadStream(file).pipe(res);
		});
	}
}
