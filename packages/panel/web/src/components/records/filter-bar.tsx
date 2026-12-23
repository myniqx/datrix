import { ListFilter, X } from "lucide-react";
import * as React from "react";
import type { PanelField, PanelSchema } from "../../../../src/shared/protocol";
import { labelFields } from "../../lib/display";
import {
	type Filter,
	filterChoices,
	filterInput,
	needsValue,
	type Operator,
	OPERATORS,
	operatorsFor,
	toCondition,
} from "../../lib/filters";
import { formatDate } from "../../lib/format";
import { findField } from "../../lib/schema";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

function Choice({
	id,
	value,
	options,
	onChange,
	placeholder,
}: {
	id: string;
	value: string;
	options: readonly (readonly [value: string, label: string])[];
	onChange: (value: string) => void;
	placeholder?: string;
}) {
	return (
		<Select value={value} onValueChange={onChange}>
			<SelectTrigger id={id}>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{options.map(([item, label]) => (
					<SelectItem key={item} value={item}>
						{label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** `<input type="datetime-local">` has no time zone, the link needs one */
function toInputValue(value: string): string {
	const date = new Date(value);
	return Number.isNaN(date.getTime())
		? value
		: formatDate(date).replace(" ", "T");
}

function FilterForm({
	schema,
	schemas,
	initial,
	onApply,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	initial?: Filter | undefined;
	onApply: (filter: Filter) => void;
}) {
	const id = React.useId();
	const fields = schema.fields.filter(
		(field) => !field.hidden && operatorsFor(field, schemas).length > 0,
	);
	const start =
		findField(schema, initial?.field ?? labelFields(schema)[0] ?? "id") ??
		fields[0];
	const [field, setField] = React.useState<PanelField | undefined>(start);
	const operators = field ? operatorsFor(field, schemas) : [];
	const [operator, setOperator] = React.useState<Operator | undefined>(
		initial?.operator ?? operators[0],
	);
	const [value, setValue] = React.useState(() =>
		field && initial && filterInput(field, initial.operator) === "datetime"
			? toInputValue(initial.value ?? "")
			: (initial?.value ?? ""),
	);
	const [invalid, setInvalid] = React.useState(false);
	if (!field || !operator) return null;

	const input = filterInput(field, operator);
	const change = (nextField: PanelField, nextOperator: Operator) => {
		// "at least 5" to "at most 5" keeps the 5
		if (
			nextField.name !== field.name ||
			filterInput(nextField, nextOperator) !== input
		) {
			setValue("");
		}
		setField(nextField);
		setOperator(nextOperator);
		setInvalid(false);
	};
	const submit = (event: React.FormEvent) => {
		event.preventDefault();
		const date = new Date(value);
		const text =
			input === "datetime" && !Number.isNaN(date.getTime())
				? date.toISOString()
				: value;
		const filter: Filter = {
			field: field.name,
			operator,
			...(needsValue(operator) && { value: text }),
		};
		if (toCondition(filter, schema, schemas)) onApply(filter);
		else setInvalid(true);
	};

	return (
		<form className="grid gap-3" onSubmit={submit}>
			<div className="grid gap-1.5">
				<Label htmlFor={`${id}-field`}>Field</Label>
				<Choice
					id={`${id}-field`}
					value={field.name}
					options={fields.map((item) => [item.name, item.name])}
					onChange={(name) => {
						const next = findField(schema, name);
						const first = next && operatorsFor(next, schemas)[0];
						if (next && first) change(next, first);
					}}
				/>
			</div>
			<div className="grid gap-1.5">
				<Label htmlFor={`${id}-operator`}>Condition</Label>
				<Choice
					id={`${id}-operator`}
					value={operator}
					options={operators.map((item) => [
						item,
						field.relation && item === "is" ? "has the id" : OPERATORS[item],
					])}
					onChange={(next) => change(field, next as Operator)}
				/>
			</div>
			{input !== "none" && (
				<div className="grid gap-1.5">
					<Label htmlFor={`${id}-value`}>Value</Label>
					{input === "choice" ? (
						<Choice
							id={`${id}-value`}
							value={value}
							options={filterChoices(field).map((item) => [item, item])}
							placeholder="Choose…"
							onChange={(next) => {
								setValue(next);
								setInvalid(false);
							}}
						/>
					) : (
						<Input
							id={`${id}-value`}
							autoFocus
							autoComplete="off"
							type={
								{
									text: "text",
									number: "number",
									day: "date",
									datetime: "datetime-local",
								}[input]
							}
							step={input === "text" || input === "day" ? undefined : "any"}
							value={value}
							aria-invalid={invalid || undefined}
							onChange={(event) => {
								setValue(event.target.value);
								setInvalid(false);
							}}
						/>
					)}
					{invalid && (
						<p className="text-destructive text-xs" role="alert">
							{value === "" ? "Enter a value" : "Not a valid value"}
						</p>
					)}
				</div>
			)}
			<Button type="submit" size="sm">
				Apply
			</Button>
		</form>
	);
}

function describeValue(filter: Filter, schema: PanelSchema): string {
	const field = findField(schema, filter.field);
	if (!field || !needsValue(filter.operator)) return "";
	const value = filter.value ?? "";
	if (filterInput(field, filter.operator) === "datetime") {
		return formatDate(new Date(value));
	}
	return field.type === "string" ? `"${value}"` : value;
}

function FilterChip({
	schema,
	schemas,
	filter,
	onChange,
	onRemove,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	filter: Filter;
	onChange: (filter: Filter) => void;
	onRemove: () => void;
}) {
	const [open, setOpen] = React.useState(false);
	return (
		<div
			data-testid="filter"
			className="flex h-8 min-w-0 max-w-full items-center rounded-md border bg-muted text-[13px]"
		>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger className="h-full min-w-0 cursor-pointer truncate rounded-l-md pr-1 pl-2.5 outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40">
					<span className="font-medium">{filter.field}</span>{" "}
					<span className="text-muted-foreground">
						{OPERATORS[filter.operator]}
					</span>{" "}
					{describeValue(filter, schema)}
				</PopoverTrigger>
				<PopoverContent>
					<FilterForm
						schema={schema}
						schemas={schemas}
						initial={filter}
						onApply={(next) => {
							setOpen(false);
							onChange(next);
						}}
					/>
				</PopoverContent>
			</Popover>
			<button
				type="button"
				aria-label={`Remove the filter on ${filter.field}`}
				onClick={onRemove}
				className="flex h-full shrink-0 cursor-pointer items-center rounded-r-md px-1.5 text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
			>
				<X className="size-3.5" />
			</button>
		</div>
	);
}

/** Active filters, all of which have to match, and a button to add one */
export function FilterBar({
	schema,
	schemas,
	filters,
	onChange,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	filters: readonly Filter[];
	onChange: (filters: readonly Filter[]) => void;
}) {
	const [open, setOpen] = React.useState(false);
	return (
		<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<Button variant="outline" size="sm">
						<ListFilter />
						Filter
					</Button>
				</PopoverTrigger>
				<PopoverContent>
					<FilterForm
						schema={schema}
						schemas={schemas}
						onApply={(filter) => {
							setOpen(false);
							onChange([...filters, filter]);
						}}
					/>
				</PopoverContent>
			</Popover>
			{filters.map((filter, index) => (
				<FilterChip
					key={`${index}-${filter.field}-${filter.operator}-${filter.value}`}
					schema={schema}
					schemas={schemas}
					filter={filter}
					onChange={(next) =>
						onChange(filters.map((item, i) => (i === index ? next : item)))
					}
					onRemove={() => onChange(filters.filter((_, i) => i !== index))}
				/>
			))}
			{filters.length > 1 && (
				<Button variant="ghost" size="sm" onClick={() => onChange([])}>
					Clear all
				</Button>
			)}
		</div>
	);
}
