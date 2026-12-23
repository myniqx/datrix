import * as React from "react";
import type { PanelField } from "../../../../src/shared/protocol";
import {
	describeRules,
	type Draft,
	type FieldErrors,
	itemName,
	parseDraft,
	textDraft,
} from "../../lib/form";
import { truncate } from "../../lib/format";
import { givenValue, valueAnswer } from "../../lib/structure";
import { FieldMessages } from "../form/messages";
import { ValueControl } from "../form/value-control";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

function emptyDraft(field: PanelField): Draft {
	switch (field.type) {
		case "string":
			return textDraft("");
		case "boolean":
			return { kind: "boolean", value: false };
		case "array":
			return { kind: "list", items: [] };
		default:
			return { kind: "unset" };
	}
}

/** One value for all rows that have none in a field that becomes required */
export function FillValue({
	field,
	answer,
	disabled,
	onAnswer,
}: {
	field: PanelField;
	answer: string | null;
	disabled: boolean;
	onAnswer: (answer: string) => void;
}) {
	const id = React.useId();
	const [draft, setDraft] = React.useState(() => emptyDraft(field));
	const [errors, setErrors] = React.useState<FieldErrors>({});
	const given = givenValue(answer);
	const isEmptyText = draft.kind === "text" && draft.text === "";
	const change = (next: Draft) => {
		setDraft(next);
		setErrors({});
	};

	return (
		<form
			aria-labelledby={`${id}-label`}
			className="grid max-w-xl grid-cols-[minmax(0,1fr)] gap-2"
			onSubmit={(event) => {
				event.preventDefault();
				const parsed = parseDraft(field, draft);
				if (!parsed.ok) {
					const name =
						parsed.item === undefined
							? field.name
							: itemName(field.name, parsed.item);
					setErrors({ [name]: [parsed.error] });
				} else {
					onAnswer(valueAnswer(parsed.value));
				}
			}}
		>
			{/* A list has no single input, its button would be called like this */}
			<Label
				id={`${id}-label`}
				{...(field.type !== "array" && { htmlFor: id })}
			>
				Value for these rows
				<span className="font-normal text-muted-foreground text-xs">
					{[field.type, describeRules(field)].filter(Boolean).join(" · ")}
				</span>
			</Label>
			{field.sensitive && field.type === "string" ? (
				<Input
					id={id}
					type="password"
					autoComplete="new-password"
					value={draft.kind === "text" ? draft.text : ""}
					onChange={(event) => change(textDraft(event.target.value))}
				/>
			) : (
				<ValueControl
					field={field}
					name={field.name}
					draft={draft}
					initial={emptyDraft(field)}
					placeholder=""
					errors={errors}
					id={id}
					aria-invalid={errors[field.name] ? true : undefined}
					aria-describedby={`${id}-messages`}
					onChange={change}
				/>
			)}
			<FieldMessages
				id={`${id}-messages`}
				errors={errors[field.name]}
				hint={undefined}
			/>
			<div className="flex flex-wrap items-center gap-3">
				<Button
					type="submit"
					variant="outline"
					size="sm"
					disabled={disabled || draft.kind === "unset"}
				>
					{isEmptyText ? "Use an empty text" : "Use this value"}
				</Button>
				{given !== undefined && (
					<span
						data-testid="given-value"
						className="min-w-0 break-all text-muted-foreground text-xs"
					>
						Chosen:{" "}
						<span className="font-mono text-foreground">
							{given === "" ? "empty text" : truncate(given)}
						</span>
					</span>
				)}
			</div>
		</form>
	);
}
