import { Link } from "@tanstack/react-router";
import { ChevronsUpDown } from "lucide-react";
import * as React from "react";
import type {
	PanelQuestion,
	PanelSchema,
	RowSample,
} from "../../../../src/shared/protocol";
import { recordLabel } from "../../lib/display";
import { findSchema, type RecordId } from "../../lib/schema";
import { assignedId, plural } from "../../lib/structure";
import { toJson, truncate } from "../../lib/format";
import { FillValue } from "./fill-value";
import { RecordPicker } from "../form/record-picker";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { Input } from "../ui/input";

const shortId = (id: RecordId) =>
	typeof id === "string" ? `…${id.slice(-8)}` : `#${id}`;

/** Rows as links. `schema` is undefined when their page cannot be opened. */
function RowLinks({
	schema,
	rows,
}: {
	schema: PanelSchema | undefined;
	rows: RowSample;
}) {
	const more = rows.count - rows.sampleIds.length;
	return (
		<span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs">
			{rows.sampleIds.map((id) =>
				schema ? (
					<Link
						key={id}
						to="/data/$model/$id"
						params={{ model: schema.name, id: String(id) }}
						title={String(id)}
						className="rounded-sm text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40"
					>
						{shortId(id)}
					</Link>
				) : (
					<span key={id} title={String(id)}>
						{shortId(id)}
					</span>
				),
			)}
			{more > 0 && (
				<span className="text-muted-foreground">
					and {plural(more, "more", "more")}
				</span>
			)}
		</span>
	);
}

/** Choice of the record that is assigned to the rows */
function AssignRecord({
	target,
	searchable,
	answer,
	disabled,
	onAssign,
}: {
	target: PanelSchema;
	/** The table has all its columns, so its records can be listed */
	searchable: boolean;
	answer: string | null;
	disabled: boolean;
	onAssign: (id: string) => void;
}) {
	const id = assignedId(answer);
	const [label, setLabel] = React.useState<{ id: string; text: string }>();
	const [text, setText] = React.useState(id ?? "");
	if (searchable) {
		return (
			<RecordPicker
				relation={{
					model: target.name,
					kind: "belongsTo",
					writable: true,
					unlinkable: true,
				}}
				target={target}
				selected={(row) => String(row["id"]) === id}
				onPick={(row) => {
					const picked = String(row["id"]);
					setLabel({ id: picked, text: recordLabel(target, row) });
					onAssign(picked);
				}}
			>
				<Button
					variant="outline"
					size="sm"
					disabled={disabled}
					data-testid="assign"
					className="max-w-full"
				>
					<span className="truncate">
						{id === undefined
							? `Choose a ${target.name} record`
							: label?.id === id
								? label.text
								: `#${id}`}
					</span>
					<ChevronsUpDown className="opacity-60" />
				</Button>
			</RecordPicker>
		);
	}
	return (
		<form
			className="flex gap-2"
			onSubmit={(event) => {
				event.preventDefault();
				if (text.trim() !== "") onAssign(text.trim());
			}}
		>
			<Input
				aria-label={`Id of the ${target.name} record`}
				placeholder={`Id of the ${target.name} record`}
				className="h-8 w-72 min-w-0"
				value={text}
				disabled={disabled}
				onChange={(event) => setText(event.target.value)}
			/>
			<Button type="submit" variant="outline" size="sm" disabled={disabled}>
				Use
			</Button>
		</form>
	);
}

export function QuestionCard({
	question,
	schemas,
	outdated,
	disabled,
	selected,
	error,
	onAnswer,
}: {
	question: PanelQuestion;
	schemas: readonly PanelSchema[];
	/** Names of schemas whose records cannot be shown yet */
	outdated: readonly string[];
	disabled: boolean;
	/** Answer to show, which the server may not have confirmed yet */
	selected: string | null;
	error: string | undefined;
	onAnswer: (answer: string) => void;
}) {
	const name = React.useId();
	const usable = (schema: string | null | undefined) =>
		schema && !outdated.includes(schema)
			? findSchema(schemas, schema)
			: undefined;
	const schema = usable(question.schema);
	const target =
		question.target === undefined
			? undefined
			: findSchema(schemas, question.target);
	const { options, answer, rows, duplicates, filled } = question;
	// Its definition is known, even if the column does not exist yet
	const field =
		question.schema && question.field
			? findSchema(schemas, question.schema)?.fields.find(
					({ name }) => name === question.field,
				)
			: undefined;

	return (
		<Card
			data-testid="question"
			data-question={question.id}
			className="min-w-0 gap-3 px-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<h3 className="min-w-0 break-words font-medium text-sm">
					{question.title}
				</h3>
				{answer === null ? (
					<Badge variant="warning">
						{options.length === 0 ? "Needs manual work" : "Open"}
					</Badge>
				) : (
					<Badge variant="success">Answered</Badge>
				)}
			</div>
			{question.message !== "" && (!duplicates || filled) && (
				<p className="break-words text-muted-foreground text-sm">
					{question.message}
				</p>
			)}
			{rows && <RowLinks schema={schema} rows={rows} />}
			{duplicates && (
				<ul className="divide-y rounded-md border text-sm">
					{duplicates.map((duplicate, index) => (
						<li
							key={index}
							className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2"
						>
							<span className="min-w-0 break-all font-mono text-[13px]">
								{duplicate.values
									.map((value) =>
										truncate(typeof value === "string" ? value : toJson(value)),
									)
									.join(" + ")}
							</span>
							<RowLinks schema={schema} rows={duplicate} />
						</li>
					))}
				</ul>
			)}
			{options.length === 0 ? (
				<p className="text-sm">
					{filled
						? `Use another value for ${filled.join(" and ")}, or change or delete the extra records, then check again.`
						: duplicates
							? "These values have to be unique. Change or delete the extra records, then check again."
							: "These rows cannot be corrected automatically. Change or delete them, then check again. To make a new field or relation required, add it as optional first, fill it in and make it required after that."}
				</p>
			) : (
				<div
					role="radiogroup"
					aria-label={question.title}
					className="grid gap-2"
				>
					{options.map((option) => {
						if (field && option.answer === "value:<value>") {
							return (
								<FillValue
									key={option.answer}
									field={field}
									answer={selected}
									disabled={disabled}
									onAnswer={onAnswer}
								/>
							);
						}
						const assigns = option.answer.startsWith("assign:");
						const checked = assigns
							? assignedId(selected) !== undefined
							: selected === option.answer;
						if (assigns && target) {
							return (
								<div
									key={option.answer}
									className="flex flex-wrap items-center gap-2 text-sm"
								>
									<span className="break-words">{option.description}:</span>
									<AssignRecord
										target={target}
										searchable={usable(target.name) !== undefined}
										answer={selected}
										disabled={disabled}
										onAssign={(id) => onAnswer(`assign:${id}`)}
									/>
								</div>
							);
						}
						return (
							<label
								key={option.answer}
								className="flex cursor-pointer items-start gap-2.5 text-sm has-disabled:cursor-default"
							>
								<input
									type="radio"
									name={name}
									value={option.answer}
									checked={checked}
									disabled={disabled}
									className="mt-0.5 size-4 shrink-0 accent-primary"
									onChange={() => onAnswer(option.answer)}
								/>
								<span className="min-w-0 break-words">
									{option.description}
								</span>
							</label>
						);
					})}
				</div>
			)}
			{error !== undefined && (
				<p role="alert" className="break-words text-destructive text-sm">
					{error}
				</p>
			)}
		</Card>
	);
}
