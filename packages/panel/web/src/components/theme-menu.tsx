import { Monitor, Moon, Sun } from "lucide-react";
import { type ThemePreference, useTheme } from "../lib/theme";
import { Button } from "./ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Tooltip } from "./ui/tooltip";

const OPTIONS = [
	{ value: "light", icon: Sun, label: "Light" },
	{ value: "dark", icon: Moon, label: "Dark" },
	{ value: "system", icon: Monitor, label: "System" },
] as const;

export function ThemeMenu() {
	const { theme, preference, setPreference } = useTheme();
	const Icon = theme === "dark" ? Moon : Sun;
	return (
		<DropdownMenu>
			<Tooltip content="Theme">
				<DropdownMenuTrigger asChild>
					<Button variant="ghost" size="icon-sm" aria-label="Theme">
						<Icon />
					</Button>
				</DropdownMenuTrigger>
			</Tooltip>
			<DropdownMenuContent align="end">
				<DropdownMenuLabel>Theme</DropdownMenuLabel>
				<DropdownMenuRadioGroup
					value={preference}
					onValueChange={(value) => setPreference(value as ThemePreference)}
				>
					{OPTIONS.map((option) => (
						<DropdownMenuRadioItem key={option.value} value={option.value}>
							<option.icon />
							{option.label}
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
