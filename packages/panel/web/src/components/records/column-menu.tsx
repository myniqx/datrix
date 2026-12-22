import { Columns3 } from "lucide-react";
import type { PanelField, PanelSchema } from "../../../../src/shared/protocol";
import { typeLabel } from "../../lib/schema";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/** Shown columns keep their order, added ones go to the end */
export function ColumnMenu({
	schema,
	columns,
	onChange,
}: {
	schema: PanelSchema;
	columns: readonly PanelField[];
	/** undefined: back to the default columns */
	onChange: (columns: readonly string[] | undefined) => void;
}) {
	const names = columns.map((field) => field.name);
	const fields = schema.fields.filter((field) => field.name !== "id");
	const item = (field: PanelField) => {
		const checked = names.includes(field.name);
		return (
			<DropdownMenuCheckboxItem
				key={field.name}
				checked={checked}
				// A table without columns would be the same as the default
				disabled={checked && names.length === 1}
				onSelect={(event) => event.preventDefault()}
				onCheckedChange={() =>
					onChange(
						checked
							? names.filter((name) => name !== field.name)
							: [...names, field.name],
					)
				}
			>
				<span className="truncate">{field.name}</span>
				<span className="ml-auto pl-4 font-mono text-[11px] text-muted-foreground">
					{typeLabel(field)}
				</span>
			</DropdownMenuCheckboxItem>
		);
	};
	const hidden = fields.filter((field) => field.hidden);
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="outline" size="sm">
					<Columns3 />
					Columns
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				collisionPadding={16}
				className="max-h-(--radix-dropdown-menu-content-available-height) w-72 overflow-y-auto"
			>
				{fields.filter((field) => !field.hidden).map(item)}
				{hidden.length > 0 && (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>Generated columns</DropdownMenuLabel>
						{hidden.map(item)}
					</>
				)}
				<DropdownMenuSeparator />
				<DropdownMenuItem
					onSelect={(event) => {
						event.preventDefault();
						onChange(undefined);
					}}
				>
					Default columns
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
