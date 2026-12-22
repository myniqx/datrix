import { ArrowDown, ArrowUp, Dices, Plus, X } from "lucide-react";
import * as React from "react";
import type { PanelFieldType } from "../../../../src/shared/protocol";
import {
	type Draft,
	type FieldErrors,
	findProblem,
	itemName,
	itemType,
	newItem,
	parseDraft,
	textDraft,
	typedDraft,
} from "../../lib/form";
import { toJson } from "../../lib/format";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { FieldMessages } from "./messages";

export interface ValueControlProps {
	field: PanelFieldType;
	/** Name in error messages and test ids */
	name: string;
	draft: Draft;
	initial: Draft;
	/** Shown while there is no value */
	placeholder: string;
	/** What applies while nothing is set */
	fallback?: unknown;
	onChange: (draft: Draft) => void;
	/** Errors of the elements of a list */
	errors: FieldErrors;
	id: string;
	"aria-invalid"?: boolean | undefined;
	"aria-describedby"?: string | undefined;
	"aria-label"?: string | undefined;
}

const LONG_TEXT = 100;

function isLong(field: PanelFieldType, text: string): boolean {
	return (
		text.includes("\n") ||
		text.length > LONG_TEXT ||
		(field.maxLength ?? 0) > 255
	);
}

function TextControl({
	field,
	draft,
	initial,
	placeholder,
	onChange,
	name: _name,
	errors: _errors,
	fallback: _fallback,
	...input
}: ValueControlProps) {
	const text = draft.kind === "text" ? draft.text : "";
	const [long, setLong] = React.useState(() => isLong(field, text));
	const area = React.useRef<HTMLTextAreaElement>(null);
	const pasted = React.useRef<number>(undefined);
	const change = (value: string) => onChange(typedDraft(field, initial, value));

	// "Undo" can bring back a text that a single line would change
	const multiline = long || text.includes("\n");
	React.useLayoutEffect(() => {
		if (!multiline || pasted.current === undefined) return;
		area.current?.focus();
		area.current?.setSelectionRange(pasted.current, pasted.current);
		pasted.current = undefined;
	}, [multiline]);

	const props = {
		...input,
		placeholder,
		value: text,
		autoComplete: "off",
		spellCheck: false,
	};
	if (multiline) {
		return (
			<Textarea
				ref={area}
				{...props}
				onChange={(event) => change(event.target.value)}
			/>
		);
	}
	return (
		<Input
			{...props}
			title="Shift+Enter starts a new line"
			onChange={(event) => change(event.target.value)}
			// A single line would drop the line breaks
			onPaste={(event) => {
				const added = event.clipboardData
					.getData("text")
					.replaceAll("\r\n", "\n");
				if (!added.includes("\n")) return;
				event.preventDefault();
				const { selectionStart, selectionEnd } = event.currentTarget;
				const start = selectionStart ?? text.length;
				change(
					text.slice(0, start) + added + text.slice(selectionEnd ?? start),
				);
				pasted.current = start + added.length;
				setLong(true);
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter" && event.shiftKey) {
					event.preventDefault();
					const start = event.currentTarget.selectionStart ?? text.length;
					const end = event.currentTarget.selectionEnd ?? start;
					change(`${text.slice(0, start)}\n${text.slice(end)}`);
					pasted.current = start + 1;
					setLong(true);
				}
			}}
		/>
	);
}

function JsonControl({
	field,
	draft,
	initial,
	placeholder,
	onChange,
	name,
	errors: _errors,
	fallback: _fallback,
	...input
}: ValueControlProps) {
	const text = draft.kind === "text" ? draft.text : "";
	const parsed = text === "" ? undefined : parseDraft(field, draft);
	return (
		<div className="grid gap-1.5">
			<Textarea
				{...input}
				placeholder={placeholder}
				value={text}
				autoComplete="off"
				spellCheck={false}
				className="font-mono text-xs leading-5"
				onChange={(event) =>
					onChange(typedDraft(field, initial, event.target.value))
				}
			/>
			{parsed && (
				<div className="flex min-h-6 items-center justify-between gap-2 text-xs">
					<span className={parsed.ok ? "text-success" : "text-warning"}>
						{parsed.ok ? "Valid JSON" : parsed.error}
					</span>
					{parsed.ok && (
						<Button
							variant="ghost"
							size="sm"
							className="h-6 px-2 text-xs"
							aria-label={`Format the JSON of ${name}`}
							onClick={() => onChange(textDraft(toJson(parsed.value, 2)))}
						>
							Format
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

/** Positions as values, because an option may not have an empty value */
function EnumControl({
	field,
	draft,
	placeholder,
	onChange,
	id,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
	"aria-label": label,
}: ValueControlProps) {
	const values = field.values ?? [];
	const current = draft.kind === "text" ? draft.text : undefined;
	const index = current === undefined ? -1 : values.indexOf(current);
	const unknown = current !== undefined && current !== "" && index < 0;
	return (
		<Select
			value={unknown ? "unknown" : index < 0 ? "" : String(index)}
			onValueChange={(position) => {
				const value = values[Number(position)];
				if (value !== undefined) onChange(textDraft(value));
			}}
		>
			<SelectTrigger
				id={id}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				aria-label={label}
			>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{unknown && (
					<SelectItem value="unknown" disabled>
						{current}
					</SelectItem>
				)}
				{values.map((value, position) => (
					<SelectItem key={value} value={String(position)}>
						{value === "" ? "(empty)" : value}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function BooleanControl({
	draft,
	placeholder,
	fallback,
	onChange,
	id,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
	"aria-label": label,
}: ValueControlProps) {
	const checked =
		draft.kind === "boolean"
			? draft.value
			: draft.kind === "unset" && fallback === true;
	return (
		<span className="flex min-h-9 items-center gap-2.5">
			<Switch
				id={id}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				aria-label={label}
				checked={checked}
				onCheckedChange={(value) => onChange({ kind: "boolean", value })}
			/>
			<span className="text-muted-foreground text-sm">
				{draft.kind === "boolean"
					? String(draft.value)
					: draft.kind === "text"
						? draft.text
						: placeholder}
			</span>
		</span>
	);
}

function ListControl({
	field,
	name,
	draft,
	placeholder,
	onChange,
	errors,
	id,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
}: ValueControlProps) {
	const container = React.useRef<HTMLDivElement>(null);
	const type = itemType(field.items ?? { type: "json" });
	const items = draft.kind === "list" ? draft.items : [];
	const change = (next: readonly Draft[]) =>
		onChange({ kind: "list", items: next });
	const move = (from: number, to: number) => {
		const next = [...items];
		const [item] = next.splice(from, 1);
		if (item) next.splice(to, 0, item);
		change(next);
	};
	const added = React.useRef(false);
	React.useEffect(() => {
		if (!added.current) return;
		added.current = false;
		container.current
			?.querySelector<HTMLElement>(
				'li:last-child :is(input, textarea, [role="switch"], [role="combobox"])',
			)
			?.focus();
	}, [items.length]);

	return (
		<div ref={container} className="grid grid-cols-[minmax(0,1fr)] gap-2">
			{draft.kind !== "list" && (
				<span className="text-muted-foreground text-sm">
					{draft.kind === "text" ? draft.text : placeholder}
				</span>
			)}
			{draft.kind === "list" && items.length === 0 && (
				<span className="text-muted-foreground text-sm">Empty list</span>
			)}
			{items.length > 0 && (
				<ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
					{items.map((item, index) => {
						const itemId = `${id}-${index}`;
						const messages = errors[itemName(name, index)];
						const problem = findProblem(type, item);
						const position = index + 1;
						return (
							<li key={index} className="grid gap-1">
								<div className="flex items-start gap-1">
									<div className="min-w-0 flex-1">
										<ValueControl
											field={type}
											name={itemName(name, index)}
											draft={item}
											// An emptied element stays an element
											initial={textDraft("")}
											placeholder={item.kind === "null" ? "null" : ""}
											errors={{}}
											id={itemId}
											aria-invalid={messages ? true : undefined}
											aria-describedby={`${itemId}-messages`}
											aria-label={`Item ${position} of ${name}`}
											onChange={(next) =>
												change(
													items.map((old, i) =>
														i === index
															? next.kind === "null"
																? textDraft("")
																: next
															: old,
													),
												)
											}
										/>
									</div>
									<span className="flex shrink-0">
										<Button
											variant="ghost"
											size="icon-sm"
											className="mt-0.5"
											aria-label={`Move item ${position} up`}
											disabled={index === 0}
											onClick={() => move(index, index - 1)}
										>
											<ArrowUp />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											className="mt-0.5"
											aria-label={`Move item ${position} down`}
											disabled={index === items.length - 1}
											onClick={() => move(index, index + 1)}
										>
											<ArrowDown />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											className="mt-0.5"
											aria-label={`Remove item ${position}`}
											onClick={() =>
												change(items.filter((_, i) => i !== index))
											}
										>
											<X />
										</Button>
									</span>
								</div>
								<FieldMessages
									id={`${itemId}-messages`}
									errors={messages}
									hint={problem}
								/>
							</li>
						);
					})}
				</ul>
			)}
			<div>
				<Button
					id={id}
					aria-invalid={invalid}
					aria-describedby={describedBy}
					variant="outline"
					size="sm"
					className="aria-invalid:border-destructive"
					onClick={() => {
						added.current = true;
						change([...items, newItem(type)]);
					}}
				>
					<Plus />
					Add item
				</Button>
			</div>
		</div>
	);
}

/** Input for a value of the type of `field`; relations have their own */
export function ValueControl(props: ValueControlProps) {
	const { field, name, draft, initial, placeholder, onChange } = props;
	const text = draft.kind === "text" ? draft.text : "";
	const {
		field: _field,
		name: _name,
		draft: _draft,
		initial: _initial,
		errors: _errors,
		fallback: _fallback,
		onChange: _onChange,
		...input
	} = props;
	const type = (event: React.ChangeEvent<HTMLInputElement>) =>
		onChange(typedDraft(field, initial, event.target.value));

	switch (field.type) {
		case "json":
			return <JsonControl {...props} />;
		case "enum":
			return <EnumControl {...props} />;
		case "boolean":
			return <BooleanControl {...props} />;
		case "array":
			return <ListControl {...props} />;
		case "number":
			return (
				<Input
					{...input}
					data-field={name}
					type="number"
					step={field.integer ? 1 : "any"}
					min={typeof field.min === "number" ? field.min : undefined}
					max={typeof field.max === "number" ? field.max : undefined}
					className="tabular-nums"
					value={text}
					onChange={type}
					// Scrolling the page would change a focused number
					onWheel={(event) => event.currentTarget.blur()}
				/>
			);
		case "date":
			return (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
					<Input
						{...input}
						data-field={name}
						type="datetime-local"
						step="any"
						className="w-auto tabular-nums"
						value={text}
						onChange={type}
					/>
					<span className="text-muted-foreground text-xs">
						{draft.kind !== "text" ? (
							placeholder
						) : Number.isNaN(new Date(text).getTime()) ? null : (
							<span className="font-mono">{new Date(text).toISOString()}</span>
						)}
					</span>
				</div>
			);
		case "uuid":
			return (
				<div className="flex gap-1">
					<Input
						{...input}
						autoComplete="off"
						spellCheck={false}
						className="font-mono text-[13px]"
						value={text}
						onChange={type}
					/>
					<Button
						variant="outline"
						size="icon"
						aria-label={`Generate a UUID for ${name}`}
						title="Generate"
						onClick={() => onChange(textDraft(crypto.randomUUID()))}
					>
						<Dices />
					</Button>
				</div>
			);
		default:
			return <TextControl {...props} />;
	}
}
