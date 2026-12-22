// Applies the theme before the first paint. Same rule as src/lib/theme.tsx.
// A file, because the Content-Security-Policy blocks inline scripts.
(() => {
	let preference = "system";
	try {
		preference = localStorage.getItem("datrix-panel.theme") || "system";
	} catch {}
	const dark =
		preference === "dark" ||
		(preference === "system" &&
			matchMedia("(prefers-color-scheme: dark)").matches);
	document.documentElement.classList.toggle("dark", dark);
})();
