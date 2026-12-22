import { Ellipsis } from "lucide-react";
import * as React from "react";
import type { PanelField, PanelSchema } from "../../../../src/shared/protocol";
import {
	describeRules,
	type Draft,
	type FieldErrors,
	findProblem,
	NULL,
	textDraft,
} from "../../lib/form";
import { formatDate, toJson, truncate } from "../../lib/format";
import {
	findSchema,
	isToMany,
	type RecordId,
	typeLabel,
} from "../../lib/schema";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Label } from "../ui/label";
import { FieldMessages } from "./messages";
import { LinksControl, RecordControl } from "./relation-control";
import { ValueControl } from "./value-control";

/** Says what is stored when nothing is entered */
function emptyText(field: PanelField, draft: Draft): string {
	switch (draft.kind) {
		case "masked":
			return "hidden, stays as it is";
		case "null":
			return "null";
		case "unset": {
			if (!field.hasDefault) return "not set";
			const { default: value } = field;
			if (value === undefined) return "set to its default when saved";
			const text =
				value instanceof Date
					? formatDate(value)
					: typeof value === "string"
						? value
						: toJson(value);
			return `default: ${truncate(text, 60)}`;
		}
		default:
			return "empty text";
	}
}

interface Option {
	readonly label: string;
	readonly draft: Draft;
}

/** Values that cannot be typed */
function valueOptions(
	field: PanelField,
	draft: Draft,
	initial: Draft,
	changed: boolean,
): readonly Option[] {
	const options: Option[] = [];
	if (changed) {
		options.push({
			label:
				initial.kind === "unset"
					? field.hasDefault
						? "Use the default"
						: "Leave unset"
					: "Undo the change",
			draft: initial,
		});
	}
	if (!field.required && !isToMany(field) && draft.kind !== "null") {
		options.push({ label: "Set to null", draft: NULL });
	}
	if (field.type === "string" && !(draft.kind === "text" && !draft.text)) {
		options.push({ label: "Set to an empty text", draft: textDraft("") });
	}
	if (
		field.type === "array" &&
		!(draft.kind === "list" && draft.items.length === 0)
	) {
		options.push({
			label: "Set to an empty list",
			draft: { kind: "list", items: [] },
		});
	}
	return options;
}

function FieldMenu({
	name,
	options,
	onChange,
}: {
	name: string;
	options: readonly Option[];
	onChange: (draft: Draft) => void;
}) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					className="text-muted-foreground"
					aria-label={`More for ${name}`}
					title="Null, empty, undo"
					disabled={options.length === 0}
				>
					<Ellipsis />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{options.map(({ label, draft }) => (
					<DropdownMenuItem key={label} onSelect={() => onChange(draft)}>
						{label}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** One field of a form: name and rules, input, messages */
export const FieldRow = React.memo(function FieldRow({
	schema,
	schemas,
	recordId,
	field,
	draft,
	initial,
	changed,
	errors,
	id,
	onChange,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	recordId: RecordId | undefined;
	field: PanelField;
	draft: Draft;
	initial: Draft;
	changed: boolean;
	/** Errors of this field and of the elements of its list */
	errors: FieldErrors;
	id: string;
	onChange: (name: string, draft: Draft) => void;
}) {
	const change = (next: Draft) => onChange(field.name, next);
	const rules = describeRules(field);
	const own = errors[field.name];
	// An untouched new form should not be full of remarks
	const hint = changed ? findProblem(field, draft) : undefined;
	// Several controls: the label names the group, not one of its buttons
	const grouped = field.type === "array" || isToMany(field);
	const labelId = `${id}-label`;
	const target = field.relation && findSchema(schemas, field.relation.model);
	const aria = {
		id,
		"aria-invalid": own ? true : undefined,
		"aria-describedby": `${id}-rules ${id}-messages`,
	};

	return (
		<div
			data-testid={`input-${field.name}`}
			className="grid gap-x-6 gap-y-2 px-5 py-4 md:grid-cols-[14rem_minmax(0,1fr)]"
		>
			<div className="flex min-w-0 flex-wrap content-start items-center gap-x-2 gap-y-1 md:pt-2">
				<Label
					id={labelId}
					htmlFor={grouped ? undefined : id}
					className="min-w-0 leading-normal"
				>
					<span className="break-all">{field.name}</span>
					{field.required && (
						<span className="text-destructive" title="Required">
							*<span className="sr-only">required</span>
						</span>
					)}
				</Label>
				<span className="font-mono text-[11px] text-muted-foreground">
					{typeLabel(field)}
				</span>
				{changed && recordId !== undefined && (
					<Badge variant="primary">changed</Badge>
				)}
			</div>
			<div className="flex min-w-0 items-start gap-1">
				<div
					{...(grouped && { role: "group", "aria-labelledby": labelId })}
					className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-1.5"
				>
					{target ? (
						isToMany(field) ? (
							<LinksControl
								{...aria}
								schema={schema}
								recordId={recordId}
								field={field}
								target={target}
								draft={draft}
								onChange={change}
							/>
						) : (
							<RecordControl
								{...aria}
								// The name of the field and what is chosen
								aria-labelledby={`${labelId} ${id}`}
								field={field}
								target={target}
								draft={draft}
								initial={initial}
								placeholder={emptyText(field, draft)}
								onChange={change}
							/>
						)
					) : (
						<ValueControl
							{...aria}
							field={field}
							name={field.name}
							draft={draft}
							initial={initial}
							placeholder={emptyText(field, draft)}
							fallback={field.default}
							errors={errors}
							onChange={change}
						/>
					)}
					<p
						id={`${id}-rules`}
						className="break-words text-muted-foreground text-xs empty:hidden"
					>
						{[field.description, rules].filter(Boolean).join(" — ")}
					</p>
					<FieldMessages id={`${id}-messages`} errors={own} hint={hint} />
				</div>
				<FieldMenu
					name={field.name}
					options={valueOptions(field, draft, initial, changed)}
					onChange={change}
				/>
			</div>
		</div>
	);
});
