import type { DatrixId, DatrixRecord, FallbackInput } from "@datrix/core";
import { useQueryClient } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import * as React from "react";
import type { PanelSchema } from "../../../../src/shared/protocol";
import { datrix } from "../../lib/client";
import {
	changedFields,
	type Draft,
	type Drafts,
	type FieldErrors,
	formData,
	formFields,
	initialDrafts,
} from "../../lib/form";
import { type FormErrors, NO_ERRORS } from "../../lib/form-errors";
import { refreshRecords } from "../../lib/records";
import { type RecordId, recordId, type Row } from "../../lib/schema";
import { explainWriteError } from "../../lib/structure";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { FieldRow } from "./field-row";

const NO_FIELD_ERRORS: FieldErrors = {};

/** Errors by field, those of list elements with the field they are in */
function errorsOf(errors: FieldErrors, name: string): FieldErrors {
	const own = Object.entries(errors).filter(
		([key]) => key === name || key.startsWith(`${name}[`),
	);
	return own.length > 0 ? Object.fromEntries(own) : NO_FIELD_ERRORS;
}

function LeaveDialog({ blocked }: { blocked: () => boolean }) {
	const blocker = useBlocker({
		shouldBlockFn: blocked,
		enableBeforeUnload: blocked,
		withResolver: true,
	});
	return (
		<AlertDialog
			open={blocker.status === "blocked"}
			onOpenChange={(open) => {
				if (!open) blocker.reset?.();
			}}
		>
			<AlertDialogContent>
				<div className="grid gap-1.5">
					<AlertDialogTitle>Leave without saving?</AlertDialogTitle>
					<AlertDialogDescription className="text-muted-foreground text-sm">
						The changes in this form will be lost.
					</AlertDialogDescription>
				</div>
				<AlertDialogFooter>
					<AlertDialogCancel asChild>
						<Button variant="outline">Keep editing</Button>
					</AlertDialogCancel>
					<Button variant="destructive" onClick={() => blocker.proceed?.()}>
						Leave
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

/** Creates a record, or changes the one in `row` */
export function RecordForm({
	schema,
	schemas,
	row,
	onSaved,
	cancel,
}: {
	schema: PanelSchema;
	schemas: readonly PanelSchema[];
	/** The stored record; later versions of it are ignored */
	row?: Row;
	onSaved: (id: RecordId | undefined) => void;
	/** Link that leaves the form */
	cancel: React.ReactNode;
}) {
	const client = useQueryClient();
	const formId = React.useId();
	const form = React.useRef<HTMLFormElement>(null);
	const alert = React.useRef<HTMLDivElement>(null);
	const saved = React.useRef(false);
	const fields = React.useMemo(() => formFields(schema), [schema]);
	const [initial] = React.useState(() => initialDrafts(fields, row));
	const [drafts, setDrafts] = React.useState<Drafts>(initial);
	const [errors, setErrors] = React.useState<FormErrors>(NO_ERRORS);
	const [saving, setSaving] = React.useState(false);
	const [failures, setFailures] = React.useState(0);
	const id = row && recordId(row);

	const changed = React.useMemo(
		() => new Set(changedFields(fields, initial, drafts)),
		[fields, initial, drafts],
	);

	const change = React.useCallback((name: string, draft: Draft) => {
		setDrafts((current) => ({ ...current, [name]: draft }));
		setErrors((current) => {
			const outdated = errorsOf(current.fields, name);
			if (outdated === NO_FIELD_ERRORS) return current;
			return {
				...current,
				fields: Object.fromEntries(
					Object.entries(current.fields).filter(([key]) => !outdated[key]),
				),
			};
		});
	}, []);

	const fail = (next: FormErrors) => {
		setErrors(next);
		setSaving(false);
		setFailures((count) => count + 1);
	};

	// Goes to the error once per failure, not when one of the errors goes away
	React.useEffect(() => {
		if (failures === 0) return;
		const target =
			alert.current ??
			form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ block: "center" });
	}, [failures]);

	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		if (saving) return;
		const result = formData(fields, initial, drafts);
		// The browser reports half a date or "1e" as an empty input
		const incomplete = [
			...(form.current?.querySelectorAll<HTMLInputElement>(
				"input[data-field]",
			) ?? []),
		].filter((input) => input.validity.badInput);
		if (!result.ok || incomplete.length > 0) {
			fail({
				fields: {
					...(!result.ok && result.errors),
					...Object.fromEntries(
						incomplete.map((input) => [
							input.dataset["field"] ?? "",
							["This value is not complete"],
						]),
					),
				},
				form: [],
			});
			return;
		}

		const data = result.data as FallbackInput;
		setSaving(true);
		setErrors(NO_ERRORS);
		try {
			const record: Row =
				id === undefined
					? await datrix.create<DatrixRecord>(schema.name, data)
					: await datrix.update<DatrixRecord>(
							schema.name,
							id as DatrixId,
							data,
						);
			saved.current = true;
			await refreshRecords(client);
			onSaved(id ?? recordId(record));
		} catch (error) {
			fail(await explainWriteError(client, error, schema, fields));
		}
	};

	return (
		<form
			ref={form}
			noValidate
			aria-label={id === undefined ? "New record" : "Edit record"}
			className="grid grid-cols-[minmax(0,1fr)] gap-4"
			onSubmit={(event) => void submit(event)}
			onKeyDown={(event) => {
				if (
					event.key === "Enter" &&
					(event.ctrlKey || event.metaKey) &&
					// Popovers are children for React only
					event.currentTarget.contains(event.target as Node)
				) {
					event.preventDefault();
					event.currentTarget.requestSubmit();
				}
			}}
		>
			<LeaveDialog blocked={() => changed.size > 0 && !saved.current} />
			{errors.form.length > 0 && (
				<Alert
					ref={alert}
					variant="destructive"
					tabIndex={-1}
					data-testid="form-error"
					className="outline-none"
				>
					<TriangleAlert />
					<AlertTitle>
						{id === undefined
							? "The record was not created"
							: "The changes were not saved"}
					</AlertTitle>
					{errors.form.map((message) => (
						<AlertDescription
							key={message}
							className="whitespace-pre-wrap break-words"
						>
							{message}
						</AlertDescription>
					))}
				</Alert>
			)}
			<fieldset disabled={saving} className="min-w-0">
				<Card className="gap-0 divide-y py-0">
					{fields.map((field) => (
						<FieldRow
							key={field.name}
							schema={schema}
							schemas={schemas}
							recordId={id}
							field={field}
							draft={drafts[field.name] as Draft}
							initial={initial[field.name] as Draft}
							changed={changed.has(field)}
							errors={errorsOf(errors.fields, field.name)}
							id={`${formId}-${field.name}`}
							onChange={change}
						/>
					))}
					{fields.length === 0 && (
						<p className="px-5 py-4 text-muted-foreground text-sm">
							This schema has no fields that can be entered.
						</p>
					)}
				</Card>
			</fieldset>
			<div className="sticky bottom-0 z-20 -mx-4 flex items-center justify-end gap-2 border-t bg-background/90 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
				<span
					role="status"
					className="mr-auto min-w-0 truncate text-muted-foreground text-xs"
				>
					{id !== undefined &&
						(changed.size === 0
							? "No changes"
							: `${changed.size} ${changed.size === 1 ? "field" : "fields"} changed`)}
				</span>
				{cancel}
				<Button
					type="submit"
					size="sm"
					loading={saving}
					disabled={id !== undefined && changed.size === 0}
					title="Ctrl+Enter"
				>
					{id === undefined ? "Create record" : "Save changes"}
				</Button>
			</div>
		</form>
	);
}
