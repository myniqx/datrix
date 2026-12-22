import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** `pnpm dev:web` talks to a panel started with `datrix panel --no-open` */
const panelUrl = process.env["PANEL_URL"] ?? "http://127.0.0.1:4680";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	build: {
		outDir: "../dist/web",
		emptyOutDir: true,
		// The Content-Security-Policy does not allow fonts in data: URLs
		assetsInlineLimit: 0,
	},
	server: {
		port: 5180,
		proxy: {
			// The server accepts only its own address as Host and Origin
			"/rpc": {
				target: panelUrl,
				changeOrigin: true,
				headers: { origin: panelUrl },
			},
		},
	},
});
