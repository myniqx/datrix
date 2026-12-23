import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp } from "lucide-react";
import type * as React from "react";
import type { PanelField, PanelSchema } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { isSortable } from "../../lib/filters";
import { findField, type RecordId, recordId, type Row } from "../../lib/schema";
import type { Sort } from "../../lib/view";
import { FieldCell } from "../fields/field-cell";
import { linkClass, Thumbnail } from "../fields/parts";
import { Checkbox } from "../ui/checkbox";
import { Skeleton } from "../ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "../ui/table";

function ColumnHead({
	field,
	sort,
	onSort,
	className,
}: {
	field: PanelField;
	sort?: Sort | undefined;
	onSort?: ((field: string) => void) | undefined;
	className?: string;
}) {
	const active = sort?.field === field.name ? sort : undefined;
	const Icon = active?.descending ? ArrowDown : ArrowUp;
	const right = field.type === "number" && field.name !== "id";
	if (!onSort || !isSortable(field)) {
		return (
			<TableHead className={cn(right && "text-right", className)}>
				{field.name}
			</TableHead>
		);
	}
	return (
		<TableHead
			className={cn(right && "text-right", className)}
			aria-sort={
				active ? (active.descending ? "descending" : "ascending") : "none"
			}
		>
			<button
				type="button"
				onClick={() => onSort(field.name)}
				className={cn(
					"group inline-flex cursor-pointer items-center gap-1 rounded-sm align-middle outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40",
					right && "flex-row-reverse",
					active && "text-foreground",
				)}
			>
				{field.name}
				<Icon
					className={cn(
						"size-3.5",
						!active &&
							"opacity-0 group-hover:opacity-50 group-focus-visible:opacity-50",
					)}
				/>
			</button>
		</TableHead>
	);
}

export interface Selection {
	readonly ids: ReadonlySet<RecordId>;
	readonly onChange: (ids: ReadonlySet<RecordId>) => void;
}

/** A larger target than the box, so that a near miss does not open the record */
function SelectCell({
	label,
	checked,
	onChange,
}: {
	label: string;
	checked: boolean | "indeterminate";
	onChange: (checked: boolean) => void;
}) {
	return (
		<label className="-my-2 flex h-11 w-11 cursor-pointer items-center justify-center">
			<Checkbox
				aria-label={label}
				checked={checked}
				onCheckedChange={(value) => onChange(value === true)}
			/>
		</label>
	);
}

/** Records as rows. The id is always the first column and links to the record. */
export function RecordTable({
	schema,
	schemas,
	columns,
	rows,
	loadingRows = 10,
	sort,
	onSort,
	selection,
	previews = false,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	columns: readonly PanelField[];
	/** undefined while loading */
	rows: readonly Row[] | undefined;
	loadingRows?: number;
	sort?: Sort;
	onSort?: (field: string) => void;
	/** Adds a column of checkboxes */
	selection?: Selection | undefined;
	/** Shows the image of the records, which has to be loaded with them */
	previews?: boolean;
}) {
	const navigate = useNavigate();
	const idField = findField(schema, "id");
	const isUuid = idField?.type === "uuid";

	/** The whole row is a link, except for the links and buttons in it */
	const openRow = (event: React.MouseEvent, id: string) => {
		const target = event.target as Element;
		if (target.closest("a, button, label") || getSelection()?.toString())
			return;
		void navigate({
			to: "/data/$model/$id",
			params: { model: schema.name, id },
		});
	};

	const shownIds = (rows ?? []).map(recordId).filter((id) => id !== undefined);
	const selected = shownIds.filter((id) => selection?.ids.has(id)).length;

	return (
		<Table>
			<TableHeader>
				<TableRow className="hover:bg-transparent">
					{selection && (
						<TableHead className="w-11 p-0">
							<SelectCell
								label="Select all records of this page"
								checked={
									selected === 0
										? false
										: selected === shownIds.length || "indeterminate"
								}
								onChange={(checked) =>
									selection.onChange(new Set(checked ? shownIds : []))
								}
							/>
						</TableHead>
					)}
					{idField && (
						<ColumnHead
							field={idField}
							sort={sort}
							onSort={onSort}
							className={cn(selection ? "pl-1" : "pl-5")}
						/>
					)}
					{columns.map((field) => (
						<ColumnHead
							key={field.name}
							field={field}
							sort={sort}
							onSort={onSort}
							className="last:pr-5"
						/>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows === undefined
					? Array.from({ length: loadingRows }, (_, index) => (
							<TableRow key={index} className="hover:bg-transparent">
								{selection && <TableCell className="w-11 p-0" />}
								<TableCell className="pl-5">
									<Skeleton className="h-5 w-8" />
								</TableCell>
								{columns.map((field) => (
									<TableCell key={field.name} className="last:pr-5">
										<Skeleton className="h-5 w-24" />
									</TableCell>
								))}
							</TableRow>
						))
					: rows.map((row, index) => {
							const id = recordId(row);
							return (
								<TableRow
									key={id ?? `row-${index}`}
									data-state={
										id !== undefined && selection?.ids.has(id)
											? "selected"
											: undefined
									}
									className={cn(id !== undefined && "cursor-pointer")}
									onClick={
										id === undefined
											? undefined
											: (event) => openRow(event, String(id))
									}
								>
									{selection && (
										<TableCell className="w-11 p-0">
											{id !== undefined && (
												<SelectCell
													label={`Select #${id}`}
													checked={selection.ids.has(id)}
													onChange={(checked) => {
														const ids = new Set(selection.ids);
														if (checked) ids.add(id);
														else ids.delete(id);
														selection.onChange(ids);
													}}
												/>
											)}
										</TableCell>
									)}
									<TableCell
										className={cn(
											"font-mono text-xs",
											selection ? "pl-1" : "pl-5",
										)}
									>
										{id !== undefined && (
											<Link
												to="/data/$model/$id"
												params={{ model: schema.name, id: String(id) }}
												className={cn(
													linkClass,
													"inline-flex items-center gap-2",
												)}
												title={String(id)}
											>
												{previews && schema.image && (
													<Thumbnail
														schema={schema}
														row={row}
														size={28}
														className="size-7"
													/>
												)}
												{/* The end of a UUID v7 is random, its start is the time */}
												{isUuid ? `…${String(id).slice(-8)}` : id}
											</Link>
										)}
									</TableCell>
									{columns.map((field) => (
										<TableCell
											key={field.name}
											className={cn(
												"h-11 py-1.5 last:pr-5",
												field.type === "number" && "text-right",
											)}
										>
											<FieldCell
												field={field}
												value={row[field.name]}
												schemas={schemas}
											/>
										</TableCell>
									))}
								</TableRow>
							);
						})}
			</TableBody>
		</Table>
	);
}
