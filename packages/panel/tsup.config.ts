import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/index.ts"],
	format: ["cjs", "esm"],
	platform: "node",
	dts: true,
	// __dirname in the ESM build
	shims: true,
	splitting: false,
	sourcemap: true,
	// dist/web is written by Vite
	clean: ["!web/**"],
});
