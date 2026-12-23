import { ArrowDown, ArrowUp, ChevronRight, Trash2, X } from "lucide-react";
import * as React from "react";
import type { PanelSchema } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import {
	FIELD_TYPES,
	type FieldDraft,
	type FieldOption,
	type FieldType,
	hasDefault,
	ITEM_TYPES,
	NO_DEFAULT,
	optionsOf,
	RELATION_KINDS,
	type TypeDraft,
	valueType,
} from "../../lib/new-schema";
import { ValueControl } from "../form/value-control";
import { Button } from "../ui/button";
import {
	ChoiceSetting,
	FormContext,
	OptionSetting,
	Setting,
	TextSetting,
	useInput,
} from "./setting";

const TYPE_TEXTS: Readonly<Record<FieldType, string>> = {
	string: "Text",
	number: "Number",
	boolean: "Yes or no",
	date: "Date and time",
	json: "Any structure",
	enum: "One of fixed values",
	array: "List of values",
	uuid: "Unique identifier",
	relation: "Link to other records",
	file: "Uploaded file",
};

const choicesOf = (types: readonly FieldType[]) =>
	Object.fromEntries(types.map((type) => [type, TYPE_TEXTS[type]]));
const FIELD_CHOICES = choicesOf(FIELD_TYPES);
const ITEM_CHOICES = choicesOf(ITEM_TYPES);

const gridClass = "grid gap-x-4 gap-y-4 sm:grid-cols-2";
const isWide = ({ input }: FieldOption) => input !== "switch";

/** Switches in one row, everything else in a grid */
function Options({
	path,
	options,
	draft,
	onChange,
}: {
	path: string;
	options: readonly FieldOption[];
	draft: TypeDraft;
	onChange: (options: TypeDraft["options"]) => void;
}) {
	const show = (option: FieldOption) => (
		<OptionSetting
			key={option.name}
			path={path}
			option={option}
			value={draft.options[option.name]}
			onChange={(value) => onChange({ ...draft.options, [option.name]: value })}
		/>
	);
	const wide = options.filter(isWide);
	const switches = options.filter((option) => !isWide(option));
	return (
		<>
			{wide.length > 0 && <div className={gridClass}>{wide.map(show)}</div>}
			{switches.length > 0 && (
				<div className="flex flex-wrap gap-x-6 gap-y-3">
					{switches.map(show)}
				</div>
			)}
		</>
	);
}

function DefaultSetting({
	path,
	field,
	onChange,
}: {
	path: string;
	field: FieldDraft;
	onChange: (value: FieldDraft["default"]) => void;
}) {
	const own = `${path}.default`;
	const { errors } = React.useContext(FormContext);
	const { aria } = useInput(own);
	return (
		<Setting
			path={own}
			label="Default"
			help="A fixed value for records created without one."
			grouped={field.type === "array"}
		>
			<div className="flex items-start gap-1">
				<div className="min-w-0 flex-1">
					<ValueControl
						{...aria}
						field={valueType(field, field.items)}
						name={own}
						draft={field.default}
						initial={NO_DEFAULT}
						placeholder="No default"
						errors={errors}
						onChange={onChange}
					/>
				</div>
				{field.default.kind !== "unset" && (
					<Button
						variant="ghost"
						size="icon-sm"
						className="mt-0.5 text-muted-foreground"
						aria-label="Remove the default"
						title="Remove the default"
						onClick={() => onChange(NO_DEFAULT)}
					>
						<X />
					</Button>
				)}
			</div>
		</Setting>
	);
}

export const FieldEditor = React.memo(function FieldEditor({
	index,
	count,
	field,
	schemas,
	schemaName,
	onChange,
	onMove,
	onRemove,
}: {
	index: number;
	count: number;
	field: FieldDraft;
	/** Models a relation can be for */
	schemas: readonly PanelSchema[];
	/** Name of the new schema, which can have relations to itself */
	schemaName: string;
	onChange: (index: number, field: FieldDraft) => void;
	onMove: (index: number, to: number) => void;
	onRemove: (index: number) => void;
}) {
	const path = `fields[${index}]`;
	const { errors } = React.useContext(FormContext);
	const [open, setOpen] = React.useState(false);
	const change = (next: Partial<FieldDraft>) =>
		onChange(index, { ...field, ...next });

	const options = optionsOf(field);
	const main = options.filter((option) => option.main);
	const more = options.filter((option) => !option.main);
	const itemOptions = field.type === "array" ? optionsOf(field.items) : [];
	const visible = [
		"name",
		"type",
		"kind",
		"model",
		"items",
		...main.map(({ name }) => name),
		...itemOptions.map(({ name }) => `items.${name}`),
	].map((name) => `${path}.${name}`);
	// An error must not be hidden
	const hasHiddenError = Object.keys(errors).some(
		(key) => key.startsWith(`${path}.`) && !visible.includes(key),
	);
	const isOpen = open || hasHiddenError;
	const set = more.filter(({ name }) => {
		const value = field.options[name];
		return value !== undefined && value !== false && value !== "";
	}).length;
	const changed = set + (field.default.kind === "unset" ? 0 : 1);
	const title = field.name.trim() || `field ${index + 1}`;
	const moreId = React.useId();

	const models = Object.fromEntries(
		schemas
			.filter(({ source }) => source === "user" || source === "plugin")
			.map(({ name }) => [name, ""]),
	);
	const itself = schemaName.trim();

	return (
		<li
			data-testid={path}
			className="grid grid-cols-[minmax(0,1fr)] gap-4 px-5 py-4"
		>
			<div className="flex items-start gap-2">
				<div className={cn(gridClass, "min-w-0 flex-1")}>
					<TextSetting
						path={`${path}.name`}
						label="Name"
						required
						placeholder="title"
						value={field.name}
						onChange={(name) => change({ name })}
					/>
					<ChoiceSetting
						path={`${path}.type`}
						label="Type"
						choices={FIELD_CHOICES}
						value={field.type}
						// The default is a value of the old type
						onChange={(type) =>
							change({ type: type as FieldType, default: NO_DEFAULT })
						}
					/>
				</div>
				<div className="mt-6 flex shrink-0 text-muted-foreground max-sm:flex-col">
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Move ${title} up`}
						disabled={index === 0}
						onClick={() => onMove(index, index - 1)}
					>
						<ArrowUp />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Move ${title} down`}
						disabled={index === count - 1}
						onClick={() => onMove(index, index + 1)}
					>
						<ArrowDown />
					</Button>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={`Remove ${title}`}
						onClick={() => onRemove(index)}
					>
						<Trash2 />
					</Button>
				</div>
			</div>
			{field.type === "relation" && (
				<div className={gridClass}>
					<ChoiceSetting
						path={`${path}.kind`}
						label="Relation"
						choices={RELATION_KINDS}
						value={field.kind}
						onChange={(kind) => change({ kind })}
					/>
					<ChoiceSetting
						path={`${path}.model`}
						label="Model"
						required
						choices={{
							...models,
							...(itself !== "" &&
								!Object.hasOwn(models, itself) && {
									[itself]: "This schema",
								}),
						}}
						value={field.model}
						onChange={(model) => change({ model })}
					/>
				</div>
			)}
			<Options
				path={path}
				options={main}
				draft={field}
				onChange={(next) => change({ options: next })}
			/>
			{field.type === "array" && (
				<div className="grid gap-4 border-l-2 pl-4">
					<div className={gridClass}>
						<ChoiceSetting
							path={`${path}.items`}
							label="Type of the items"
							choices={ITEM_CHOICES}
							value={field.items.type}
							onChange={(type) =>
								change({
									items: { ...field.items, type: type as FieldType },
									default: NO_DEFAULT,
								})
							}
						/>
					</div>
					<Options
						path={`${path}.items`}
						options={itemOptions}
						draft={field.items}
						onChange={(next) =>
							change({ items: { ...field.items, options: next } })
						}
					/>
				</div>
			)}
			<div className="grid grid-cols-[minmax(0,1fr)] gap-4">
				<button
					type="button"
					aria-expanded={isOpen}
					aria-controls={moreId}
					className="flex w-fit cursor-pointer items-center gap-1 rounded-sm font-medium text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
					onClick={() => setOpen(!isOpen)}
				>
					<ChevronRight
						className={cn(
							"size-3.5 transition-transform",
							isOpen && "rotate-90",
						)}
					/>
					More options{!isOpen && changed > 0 && ` (${changed} set)`}
				</button>
				{isOpen && (
					<div id={moreId} className="grid grid-cols-[minmax(0,1fr)] gap-4">
						{hasDefault(field.type) && (
							<DefaultSetting
								path={path}
								field={field}
								onChange={(value) => change({ default: value })}
							/>
						)}
						<Options
							path={path}
							options={more}
							draft={field}
							onChange={(next) => change({ options: next })}
						/>
					</div>
				)}
			</div>
		</li>
	);
});
