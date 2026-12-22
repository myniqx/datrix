import * as React from "react";
import { readStorage, writeStorage } from "./storage";

export type ThemePreference = "light" | "dark" | "system";
type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "theme";
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

function readPreference(): ThemePreference {
	const value = readStorage(STORAGE_KEY);
	return value === "light" || value === "dark" ? value : "system";
}

function resolve(preference: ThemePreference): ResolvedTheme {
	if (preference === "system") return media().matches ? "dark" : "light";
	return preference;
}

interface ThemeContextValue {
	readonly preference: ThemePreference;
	readonly theme: ResolvedTheme;
	readonly setPreference: (preference: ThemePreference) => void;
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

/** public/theme.js applies the theme of the first paint, this handles changes */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
	const [preference, setPreferenceState] = React.useState(readPreference);
	const [theme, setTheme] = React.useState(() => resolve(preference));

	React.useEffect(() => {
		const apply = () => {
			const next = resolve(preference);
			setTheme(next);
			document.documentElement.classList.toggle("dark", next === "dark");
		};
		apply();
		if (preference !== "system") return undefined;
		const query = media();
		query.addEventListener("change", apply);
		return () => query.removeEventListener("change", apply);
	}, [preference]);

	const value = React.useMemo(
		() => ({
			preference,
			theme,
			setPreference: (next: ThemePreference) => {
				writeStorage(STORAGE_KEY, next);
				setPreferenceState(next);
			},
		}),
		[preference, theme],
	);
	return (
		<ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
	);
}

export function useTheme(): ThemeContextValue {
	const context = React.useContext(ThemeContext);
	if (!context) throw new Error("useTheme must be used inside ThemeProvider");
	return context;
}
