import { useQuery } from "@tanstack/react-query";
import { Check, Search } from "lucide-react";
import * as React from "react";
import type {
	PanelRelation,
	PanelSchema,
} from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { truncate } from "../../lib/format";
import { detailField, PICKER_SIZE, pickerQuery } from "../../lib/picker";
import { recordLabel } from "../../lib/display";
import type { Row } from "../../lib/schema";
import { Thumbnail } from "../fields/parts";
import { DataErrorText } from "../mismatch";
import { Input } from "../ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Spinner } from "../ui/spinner";

const SEARCH_DELAY = 200;

/** Label of a record that is, or could be, linked */
export function RecordSummary({
	target,
	row,
}: {
	target: PanelSchema;
	row: Row;
}) {
	const detail = detailField(target);
	const extra = detail === undefined ? undefined : row[detail];
	const label = recordLabel(target, row);
	const id = `#${String(row["id"])}`;
	return (
		<span className="flex min-w-0 flex-1 items-center gap-2">
			{target.image && (
				<Thumbnail schema={target} row={row} size={32} className="size-8" />
			)}
			<span className="grid min-w-0">
				<span className="truncate">{label}</span>
				<span className="truncate text-muted-foreground text-xs">
					{[
						label !== id && id,
						typeof extra === "string" && truncate(extra, 60),
					]
						.filter(Boolean)
						.join(" · ")}
				</span>
			</span>
		</span>
	);
}

function PickerList({
	relation,
	target,
	selected,
	multiple,
	note,
	onPick,
}: Omit<RecordPickerProps, "children" | "disabled">) {
	const id = React.useId();
	const [text, setText] = React.useState("");
	const [search, setSearch] = React.useState("");
	const [active, setActive] = React.useState(0);
	const list = React.useRef<HTMLDivElement>(null);

	React.useEffect(() => {
		const timer = setTimeout(() => {
			setSearch(text);
			setActive(0);
		}, SEARCH_DELAY);
		return () => clearTimeout(timer);
	}, [text]);

	const query = useQuery(pickerQuery(relation, target, search));
	const rows = query.data?.slice(0, PICKER_SIZE) ?? [];
	const index = Math.min(active, rows.length - 1);
	const optionId = (position: number) => `${id}-option-${position}`;

	React.useEffect(() => {
		list.current
			?.querySelector('[data-active="true"]')
			?.scrollIntoView({ block: "nearest" });
	}, [index]);

	const move = (event: React.KeyboardEvent) => {
		const last = rows.length - 1;
		const next = {
			ArrowDown: index >= last ? 0 : index + 1,
			ArrowUp: index <= 0 ? last : index - 1,
		}[event.key];
		if (next !== undefined) {
			event.preventDefault();
			setActive(next);
		} else if (event.key === "Enter") {
			event.preventDefault();
			const row = rows[index];
			// Results of an earlier text would link the wrong record
			if (row && text === search && !query.isPlaceholderData) onPick(row);
		}
	};

	return (
		<div className="grid grid-cols-[minmax(0,1fr)]">
			<div className="relative border-b p-2">
				<Search className="absolute top-1/2 left-5 size-4 -translate-y-1/2 text-muted-foreground" />
				<Input
					role="combobox"
					aria-expanded
					aria-controls={`${id}-list`}
					aria-activedescendant={index >= 0 ? optionId(index) : undefined}
					aria-label={`Search ${target.name}`}
					placeholder={`Search ${target.name} by text or id`}
					autoComplete="off"
					className="pl-9"
					value={text}
					onChange={(event) => setText(event.target.value)}
					onKeyDown={move}
				/>
				{query.isFetching && (
					<Spinner className="absolute top-1/2 right-5 size-4 -translate-y-1/2 text-muted-foreground" />
				)}
			</div>
			<div
				ref={list}
				id={`${id}-list`}
				role="listbox"
				aria-label={target.name}
				aria-multiselectable={multiple || undefined}
				className="max-h-72 overflow-y-auto p-1"
			>
				{rows.map((row, position) => {
					const isSelected = selected(row);
					return (
						<div
							key={String(row["id"])}
							id={optionId(position)}
							role="option"
							tabIndex={-1}
							aria-selected={isSelected}
							data-active={position === index}
							className={cn(
								"flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm",
								position === index && "bg-accent text-accent-foreground",
							)}
							onMouseMove={() => setActive(position)}
							// The search keeps the focus
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => onPick(row)}
						>
							<RecordSummary target={target} row={row} />
							{isSelected && <Check className="size-4 shrink-0" />}
						</div>
					);
				})}
			</div>
			<div
				role="status"
				className="px-3 pb-2 text-muted-foreground text-xs empty:hidden"
			>
				{query.isError ? (
					<DataErrorText error={query.error} />
				) : query.isSuccess && rows.length === 0 ? (
					"No records found"
				) : (query.data?.length ?? 0) > PICKER_SIZE ? (
					"There are more records, search to find them"
				) : null}
			</div>
			{note && (
				<p className="border-t px-3 py-2 text-muted-foreground text-xs">
					{note}
				</p>
			)}
		</div>
	);
}

export interface RecordPickerProps {
	relation: PanelRelation;
	target: PanelSchema;
	selected: (row: Row) => boolean;
	/** Stays open after a choice */
	multiple?: boolean;
	note?: string | undefined;
	onPick: (row: Row) => void;
	/** The button that opens it */
	children: React.ReactNode;
}

/** Popover with a search over the records of `target` */
export function RecordPicker({
	children,
	onPick,
	multiple = false,
	...props
}: RecordPickerProps) {
	const [open, setOpen] = React.useState(false);
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>{children}</PopoverTrigger>
			<PopoverContent className="w-96 overflow-hidden p-0">
				<PickerList
					{...props}
					multiple={multiple}
					onPick={(row) => {
						onPick(row);
						if (!multiple) setOpen(false);
					}}
				/>
			</PopoverContent>
		</Popover>
	);
}
