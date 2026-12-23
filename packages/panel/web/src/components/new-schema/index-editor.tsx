import { Plus, Trash2, X } from "lucide-react";
import {
	type FieldDraft,
	hasColumn,
	type IndexDraft,
	TIMESTAMPS,
} from "../../lib/new-schema";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import {
	ChoiceSetting,
	Setting,
	SwitchSetting,
	TextSetting,
	useInput,
} from "./setting";

/** Only PostgreSQL has more than one of them */
const INDEX_TYPES = {
	btree: "For equality, ranges and sorting",
	hash: "For equality only",
	gist: "For ranges and geometry",
	gin: "For lists and JSON",
};

export function IndexEditor({
	index,
	draft,
	fields,
	onChange,
	onRemove,
}: {
	index: number;
	draft: IndexDraft;
	fields: readonly FieldDraft[];
	onChange: (draft: IndexDraft) => void;
	onRemove: () => void;
}) {
	const path = `indexes[${index}]`;
	const { aria } = useInput(`${path}.fields`);
	const change = (next: Partial<IndexDraft>) => onChange({ ...draft, ...next });
	const nameOf = (key: string): string => {
		const position = fields.findIndex((field) => field.key === key);
		if (position < 0) return key;
		return fields[position]!.name.trim() || `field ${position + 1}`;
	};
	const free = [
		...fields.filter(hasColumn).map(({ key }) => key),
		...TIMESTAMPS,
	].filter((key) => !draft.fields.includes(key));
	return (
		<li
			data-testid={path}
			className="grid grid-cols-[minmax(0,1fr)] gap-4 px-5 py-4"
		>
			<div className="flex items-start gap-2">
				<Setting
					path={`${path}.fields`}
					label="Fields"
					help="The order matters: put the one you always filter by first."
					required
					grouped
					className="flex-1"
				>
					<div className="flex min-h-9 flex-wrap items-center gap-1.5">
						{draft.fields.map((key) => (
							<Badge key={key} variant="outline" className="gap-1 py-1">
								{nameOf(key)}
								<button
									type="button"
									aria-label={`Remove ${nameOf(key)}`}
									className="cursor-pointer rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
									onClick={() =>
										change({
											fields: draft.fields.filter((other) => other !== key),
										})
									}
								>
									<X className="size-3" />
								</button>
							</Badge>
						))}
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									{...aria}
									variant="outline"
									size="sm"
									className="aria-invalid:border-destructive"
									disabled={free.length === 0}
								>
									<Plus />
									Add
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="start">
								{free.map((key) => (
									<DropdownMenuItem
										key={key}
										onSelect={() => change({ fields: [...draft.fields, key] })}
									>
										{nameOf(key)}
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</Setting>
				<Button
					variant="ghost"
					size="icon-sm"
					className="mt-6 text-muted-foreground"
					aria-label={`Remove index ${index + 1}`}
					onClick={onRemove}
				>
					<Trash2 />
				</Button>
			</div>
			<div className="grid gap-4 sm:grid-cols-2">
				<TextSetting
					path={`${path}.name`}
					label="Name"
					help="Without it, one is chosen."
					value={draft.name}
					onChange={(name) => change({ name })}
				/>
				<ChoiceSetting
					path={`${path}.type`}
					label="Type"
					help="Only PostgreSQL has all of them."
					choices={INDEX_TYPES}
					none="Default"
					value={draft.type}
					onChange={(type) => change({ type })}
				/>
			</div>
			<SwitchSetting
				path={`${path}.unique`}
				label="Unique"
				help="No two records can have the same values."
				value={draft.unique}
				onChange={(unique) => change({ unique })}
			/>
		</li>
	);
}
