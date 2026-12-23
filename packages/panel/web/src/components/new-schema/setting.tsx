import * as React from "react";
import { cn } from "../../lib/cn";
import type { FieldErrors } from "../../lib/form";
import type { FieldOption } from "../../lib/new-schema";
import { FieldMessages } from "../form/messages";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

/** Errors by path, and the prefix of the ids of the inputs */
export const FormContext = React.createContext<{
	readonly id: string;
	readonly errors: FieldErrors;
}>({ id: "", errors: {} });

/** Properties for the input at `path` in the schema */
export function useInput(path: string) {
	const { id, errors } = React.useContext(FormContext);
	return {
		messages: errors[path],
		aria: {
			id: `${id}-${path}`,
			"aria-invalid": errors[path] ? true : undefined,
			"aria-describedby": `${id}-${path}-help ${id}-${path}-messages`,
		},
	};
}

/** Label, input, help and errors */
export function Setting({
	path,
	label,
	help,
	required = false,
	grouped = false,
	className,
	children,
}: {
	path: string;
	label: string;
	help?: React.ReactNode;
	required?: boolean;
	/** Several controls: the label names all of them */
	grouped?: boolean;
	className?: string;
	children: React.ReactNode;
}) {
	const { aria, messages } = useInput(path);
	return (
		<div
			{...(grouped && {
				role: "group",
				"aria-labelledby": `${aria.id}-label`,
			})}
			data-testid={`setting-${path}`}
			className={cn(
				"grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-1.5",
				className,
			)}
		>
			<Label
				id={`${aria.id}-label`}
				{...(!grouped && { htmlFor: aria.id })}
				className="leading-normal"
			>
				{label}
				{required && (
					<span className="text-destructive" title="Required">
						*<span className="sr-only">required</span>
					</span>
				)}
			</Label>
			{children}
			<p
				id={`${aria.id}-help`}
				className="text-muted-foreground text-xs empty:hidden"
			>
				{help}
			</p>
			<FieldMessages id={`${aria.id}-messages`} errors={messages} />
		</div>
	);
}

export function TextSetting({
	path,
	label,
	help,
	value,
	onChange,
	required = false,
	className,
	...input
}: {
	path: string;
	label: string;
	help?: React.ReactNode;
	value: string;
	onChange: (value: string) => void;
	required?: boolean;
	className?: string;
	placeholder?: string | undefined;
	list?: string;
	type?: string;
	inputMode?: "decimal";
}) {
	const { aria } = useInput(path);
	return (
		<Setting
			path={path}
			label={label}
			help={help}
			required={required}
			className={className ?? ""}
		>
			<Input
				{...aria}
				{...input}
				data-field={path}
				autoComplete="off"
				spellCheck={false}
				value={value}
				onChange={(event) => onChange(event.target.value)}
			/>
		</Setting>
	);
}

/** Radix has no empty value, which stands for "not set" here */
const NONE = "none";

/** `choices` with what each of them does */
export function ChoiceSetting({
	path,
	label,
	help,
	choices,
	none,
	value,
	onChange,
	required = false,
	className,
}: {
	path: string;
	label: string;
	help?: React.ReactNode;
	choices: Readonly<Record<string, string>>;
	/** Text for "not set", without it something has to be chosen */
	none?: string;
	value: string;
	onChange: (value: string) => void;
	required?: boolean;
	className?: string;
}) {
	const { aria } = useInput(path);
	return (
		<Setting
			path={path}
			label={label}
			help={help ?? choices[value]}
			required={required}
			className={className ?? ""}
		>
			<Select
				value={value === "" && none !== undefined ? NONE : value}
				onValueChange={(next) => onChange(next === NONE ? "" : next)}
			>
				<SelectTrigger {...aria}>
					<SelectValue placeholder="Choose">
						{value === "" ? none : value}
					</SelectValue>
				</SelectTrigger>
				<SelectContent>
					{none !== undefined && <SelectItem value={NONE}>{none}</SelectItem>}
					{Object.entries(choices).map(([name, text]) => (
						<SelectItem key={name} value={name}>
							{name}
							{text !== "" && (
								<span className="text-muted-foreground text-xs"> {text}</span>
							)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</Setting>
	);
}

export function SwitchSetting({
	path,
	label,
	help,
	value,
	onChange,
}: {
	path: string;
	label: string;
	help?: string | undefined;
	value: boolean;
	onChange: (value: boolean) => void;
}) {
	const { aria, messages } = useInput(path);
	return (
		<div className="grid content-start gap-1" data-testid={`setting-${path}`}>
			<div className="flex min-h-5 items-center gap-2" title={help}>
				<Switch {...aria} checked={value} onCheckedChange={onChange} />
				<Label htmlFor={aria.id}>{label}</Label>
			</div>
			<p id={`${aria.id}-help`} className="sr-only">
				{help}
			</p>
			<FieldMessages id={`${aria.id}-messages`} errors={messages} />
		</div>
	);
}

/** The input for an option of a field */
export function OptionSetting({
	path,
	option,
	value,
	onChange,
}: {
	/** Of the field */
	path: string;
	option: FieldOption;
	value: string | boolean | undefined;
	onChange: (value: string | boolean) => void;
}) {
	const own = `${path}.${option.name}`;
	const { aria } = useInput(own);
	const text = typeof value === "string" ? value : "";
	const common = { path: own, label: option.label, help: option.help };
	if (option.input === "switch") {
		return (
			<SwitchSetting {...common} value={value === true} onChange={onChange} />
		);
	}
	if (option.choices) {
		return (
			<ChoiceSetting
				{...common}
				choices={option.choices}
				none="Default"
				value={text}
				onChange={onChange}
			/>
		);
	}
	if (option.input === "lines") {
		return (
			<Setting {...common} required={option.name === "values"}>
				<Textarea
					{...aria}
					placeholder={option.placeholder}
					spellCheck={false}
					value={text}
					onChange={(event) => onChange(event.target.value)}
				/>
			</Setting>
		);
	}
	return (
		<TextSetting
			{...common}
			placeholder={option.placeholder}
			value={text}
			onChange={onChange}
			{...(option.input === "number" && { inputMode: "decimal" })}
			{...(option.input === "date" && { type: "datetime-local" })}
		/>
	);
}
