import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus, TriangleAlert } from "lucide-react";
import * as React from "react";
import { encode } from "../../../src/shared/codec";
import type {
	NewSchema,
	ProjectStatus,
	SchemaCreated,
	SchemaPreview,
} from "../../../src/shared/protocol";
import { ErrorState } from "../components/error-state";
import { FieldMessages } from "../components/form/messages";
import { LeaveDialog } from "../components/leave-dialog";
import { FieldEditor } from "../components/new-schema/field-editor";
import { Finish } from "../components/new-schema/finish";
import { IndexEditor } from "../components/new-schema/index-editor";
import { Preview } from "../components/new-schema/preview";
import { FormContext, TextSetting } from "../components/new-schema/setting";
import { PageHeader } from "../components/page-header";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "../components/ui/card";
import { Checkbox } from "../components/ui/checkbox";
import { Label } from "../components/ui/label";
import { Skeleton } from "../components/ui/skeleton";
import { callAction, DatrixRpcError } from "../lib/client";
import { type FormErrors, NO_ERRORS } from "../lib/form-errors";
import {
	describeSchema,
	type FieldDraft,
	newField,
	newIndex,
	newSchema,
	replaceAt,
	type SchemaDraft,
	schemaErrors,
} from "../lib/new-schema";
import { projectQuery } from "../lib/project";
import { schemasQuery } from "../lib/queries";
import { NotFound } from "./not-found";

const PREVIEW_DELAY = 400;

interface Checked {
	/** Encoded description this is about */
	readonly key: string;
	/** The last one that worked, with an error the one before it */
	readonly preview?: SchemaPreview | undefined;
	readonly error?: unknown;
}

function firstMessage({ fields, form }: FormErrors): string | undefined {
	const [field] = Object.entries(fields);
	if (!field) return form[0];
	// These messages name the file
	return field[0] === "file" ? field[1][0] : `${field[0]}: ${field[1][0]}`;
}

interface Created {
	readonly name: string;
	readonly result: SchemaCreated;
	readonly withTypes: boolean;
}

function SchemaForm({
	project,
	onCreated,
}: {
	project: ProjectStatus;
	onCreated: (created: Created) => void;
}) {
	const { data: schemas } = useSuspenseQuery(schemasQuery);
	const id = React.useId();
	const form = React.useRef<HTMLFormElement>(null);
	const saved = React.useRef(false);
	const [initial] = React.useState(newSchema);
	const [draft, setDraft] = React.useState<SchemaDraft>(initial);
	const [withTypes, setWithTypes] = React.useState(true);
	const [checked, setChecked] = React.useState<Checked>();
	/** Errors are shown after the first attempt, then they follow the form */
	const [strict, setStrict] = React.useState(false);
	const [errors, setErrors] = React.useState<FormErrors>(NO_ERRORS);
	const [saving, setSaving] = React.useState(false);
	const [failures, setFailures] = React.useState(0);
	const isPristine = draft === initial;

	const described = React.useMemo(() => describeSchema(draft), [draft]);
	const key = React.useMemo(
		() => (described.ok ? encode(described.schema) : undefined),
		[described],
	);

	/** The answer for what is in the form now */
	const latest =
		checked !== undefined && checked.key === key ? checked : undefined;

	const change = (next: Partial<SchemaDraft>) =>
		setDraft((current) => ({ ...current, ...next }));
	/** Paths have positions, so errors would move to another field */
	const restructure = (next: (current: SchemaDraft) => SchemaDraft) => {
		setErrors(NO_ERRORS);
		setDraft(next);
	};
	const changeField = React.useCallback(
		(index: number, field: FieldDraft) =>
			setDraft((current) => ({
				...current,
				fields: replaceAt(current.fields, index, field),
			})),
		[],
	);
	const moveField = React.useCallback((index: number, to: number) => {
		setErrors(NO_ERRORS);
		setDraft((current) => {
			const fields = [...current.fields];
			fields.splice(to, 0, ...fields.splice(index, 1));
			return { ...current, fields };
		});
	}, []);
	const removeField = React.useCallback((index: number) => {
		setErrors(NO_ERRORS);
		setDraft((current) => {
			const removed = current.fields[index]?.key;
			return {
				...current,
				fields: current.fields.filter((_, i) => i !== index),
				indexes: current.indexes.map((entry) => ({
					...entry,
					fields: entry.fields.filter((field) => field !== removed),
				})),
			};
		});
	}, []);

	const check = React.useCallback(
		(schema: NewSchema, schemaKey: string): Promise<Checked> =>
			callAction("schema.preview", schema).then(
				(preview) => ({ key: schemaKey, preview }),
				(error: unknown) => ({ key: schemaKey, error }),
			),
		[],
	);
	const keep = (next: Checked) =>
		setChecked((current) => ({
			...next,
			preview: next.preview ?? current?.preview,
		}));

	// The preview follows the form
	React.useEffect(() => {
		if (isPristine || saving) return;
		if (!described.ok) {
			if (strict) setErrors({ fields: described.errors, form: [] });
			return;
		}
		if (key === undefined || latest) return;
		let isOutdated = false;
		const timer = setTimeout(() => {
			void check(described.schema, key).then((next) => {
				if (isOutdated) return;
				keep(next);
				if (strict) {
					setErrors(
						next.error === undefined
							? NO_ERRORS
							: schemaErrors(next.error, draft),
					);
				}
			});
		}, PREVIEW_DELAY);
		return () => {
			isOutdated = true;
			clearTimeout(timer);
		};
	}, [described, key, latest, strict, saving, isPristine, draft, check]);

	// Goes to the error once per attempt
	React.useEffect(() => {
		if (failures === 0) return;
		const target = form.current?.querySelector<HTMLElement>(
			'[data-testid="form-error"], [aria-invalid="true"]',
		);
		target?.focus({ preventScroll: true });
		target?.scrollIntoView({ block: "center" });
	}, [failures]);

	const fail = (next: FormErrors) => {
		setErrors(next);
		setSaving(false);
		setFailures((count) => count + 1);
	};

	const submit = async () => {
		if (saving) return;
		setStrict(true);
		// The browser reports half a date or "1e" as an empty input
		const incomplete = [
			...(form.current?.querySelectorAll<HTMLInputElement>(
				"input[data-field]",
			) ?? []),
		].filter((input) => input.validity.badInput);
		if (!described.ok || key === undefined || incomplete.length > 0) {
			fail({
				fields: {
					...(!described.ok && described.errors),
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
		const { schema } = described;
		setSaving(true);
		setErrors(NO_ERRORS);
		const current: Checked =
			latest !== undefined && latest.error === undefined
				? latest
				: await check(schema, key);
		keep(current);
		if (!current.preview) {
			fail(schemaErrors(current.error, draft));
			return;
		}
		try {
			const result = await callAction(
				"schema.create",
				schema,
				current.preview.hash,
			);
			saved.current = true;
			onCreated({ name: schema.name, result, withTypes });
		} catch (error) {
			if (error instanceof DatrixRpcError && error.code === "PANEL_OUTDATED") {
				keep(await check(schema, key));
			}
			fail(schemaErrors(error, draft));
		}
	};

	let hint: string | undefined;
	if (isPristine) hint = "Enter a name and the first field to see the code.";
	else if (!described.ok) {
		hint = firstMessage({ fields: described.errors, form: [] });
	} else if (latest?.error !== undefined) {
		hint = firstMessage(schemaErrors(latest.error, draft));
	}
	// "fields[0].name" says nothing to a reader
	hint = hint?.replace(/fields\[(\d+)\]\.?/, (_, position: string) => {
		const index = Number(position);
		const name = draft.fields[index]?.name.trim();
		return `Field ${name ? `'${name}'` : index + 1}, `;
	});

	const names = draft.fields
		.map((field) => field.name.trim())
		.filter((name) => name !== "");
	return (
		<FormContext.Provider value={{ id, errors: errors.fields }}>
			<form
				ref={form}
				noValidate
				aria-label="New schema"
				className="grid grid-cols-[minmax(0,1fr)] gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
				onKeyDown={(event) => {
					if (event.key !== "Enter") return;
					// Popovers are children for React only
					if (!event.currentTarget.contains(event.target as Node)) return;
					if (event.ctrlKey || event.metaKey) {
						event.preventDefault();
						event.currentTarget.requestSubmit();
					} else if (event.target instanceof HTMLInputElement) {
						// Files are not written by accident
						event.preventDefault();
					}
				}}
			>
				<LeaveDialog
					blocked={() => !isPristine && !saved.current}
					title="Leave without creating the schema?"
					description="Everything entered in this form will be lost."
				/>
				{errors.form.length > 0 && (
					<Alert
						variant="destructive"
						tabIndex={-1}
						data-testid="form-error"
						className="outline-none"
					>
						<TriangleAlert />
						<AlertTitle>The schema was not created</AlertTitle>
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
				<div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
					<fieldset
						disabled={saving}
						className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
					>
						<Card>
							<CardHeader>
								<CardTitle>Schema</CardTitle>
								<CardDescription>
									Hooks, permissions, functions and custom validators are
									written in the file afterwards.
								</CardDescription>
							</CardHeader>
							<CardContent className="grid gap-4 sm:grid-cols-2">
								<TextSetting
									path="name"
									label="Name"
									required
									placeholder="blogPost"
									help="In the singular. Used in queries and in the API."
									value={draft.name}
									onChange={(name) => {
										// Relations to itself follow
										const before = draft.name.trim();
										change({
											name,
											fields: draft.fields.map((field) =>
												before !== "" &&
												field.model === before &&
												!schemas.some((schema) => schema.name === before)
													? { ...field, model: name.trim() }
													: field,
											),
										});
									}}
								/>
								<TextSetting
									path="tableName"
									label="Table"
									help="Name in the database. Without it, one is chosen."
									value={draft.tableName}
									onChange={(tableName) => change({ tableName })}
								/>
								<TextSetting
									path="file"
									label="File"
									help="Inside the project. Without it, one that fits is chosen."
									placeholder={checked?.preview?.file}
									className="sm:col-span-2"
									value={draft.file}
									onChange={(file) => change({ file })}
								/>
							</CardContent>
						</Card>
						<Card className="gap-0 pb-0">
							<CardHeader className="pb-5">
								<CardTitle>Fields</CardTitle>
								<CardDescription>
									<code className="font-mono text-[13px]">id</code>,{" "}
									<code className="font-mono text-[13px]">createdAt</code> and{" "}
									<code className="font-mono text-[13px]">updatedAt</code> are
									added to every schema.
								</CardDescription>
								<FieldMessages
									id={`${id}-fields-messages`}
									errors={errors.fields["fields"]}
								/>
							</CardHeader>
							<ul className="divide-y border-t">
								{draft.fields.map((field, index) => (
									<FieldEditor
										key={field.key}
										index={index}
										count={draft.fields.length}
										field={field}
										schemas={schemas}
										schemaName={draft.name}
										onChange={changeField}
										onMove={moveField}
										onRemove={removeField}
									/>
								))}
							</ul>
							<div className="border-t px-5 py-4">
								<Button
									variant="outline"
									size="sm"
									onClick={() =>
										change({ fields: [...draft.fields, newField()] })
									}
								>
									<Plus />
									Add field
								</Button>
							</div>
						</Card>
						<Card className="gap-0 pb-0">
							<CardHeader className="pb-5">
								<CardTitle>Indexes</CardTitle>
								<CardDescription>
									Make filters and sorting on these fields faster.
								</CardDescription>
								<CardAction>
									<Button
										variant="outline"
										size="sm"
										onClick={() =>
											change({ indexes: [...draft.indexes, newIndex()] })
										}
									>
										<Plus />
										Add index
									</Button>
								</CardAction>
							</CardHeader>
							<ul className="divide-y border-t empty:hidden">
								{draft.indexes.map((entry, index) => (
									<IndexEditor
										key={entry.key}
										index={index}
										draft={entry}
										fields={draft.fields}
										onChange={(next) =>
											change({ indexes: replaceAt(draft.indexes, index, next) })
										}
										onRemove={() =>
											restructure((current) => ({
												...current,
												indexes: current.indexes.filter((_, i) => i !== index),
											}))
										}
									/>
								))}
							</ul>
						</Card>
						<Card>
							<CardHeader>
								<CardTitle>Display</CardTitle>
								<CardDescription>
									How the panel shows a record in links and lists. Without it,
									common names such as name and title are used.
								</CardDescription>
							</CardHeader>
							<CardContent className="grid gap-4 sm:grid-cols-2">
								<datalist id={`${id}-names`}>
									{[...new Set(names)].map((name) => (
										<option key={name} value={name} />
									))}
								</datalist>
								<TextSetting
									path="display.label"
									label="Label"
									list={`${id}-names`}
									help="A field, or a text such as {firstName} {lastName}"
									value={draft.label}
									onChange={(label) => change({ label })}
								/>
								<TextSetting
									path="display.image"
									label="Image"
									list={`${id}-names`}
									help="A field, or an address such as https://cdn.example.com/{key}"
									value={draft.image}
									onChange={(image) => change({ image })}
								/>
							</CardContent>
						</Card>
					</fieldset>
					<div className="min-w-0 xl:sticky xl:top-18 xl:max-h-[calc(100svh-9.5rem)] xl:overflow-y-auto">
						<Preview
							preview={checked?.preview}
							outdated={!isPristine && latest === undefined}
							hint={hint}
						/>
					</div>
				</div>
				<div className="sticky bottom-0 z-20 -mx-4 flex flex-wrap items-center justify-end gap-2 border-t bg-background/90 px-4 py-3 backdrop-blur md:-mx-8 md:px-8">
					{project.canGenerateTypes && project.canReload && (
						<div className="mr-auto flex items-center gap-2">
							<Checkbox
								id={`${id}-types`}
								checked={withTypes}
								disabled={saving}
								onCheckedChange={(value) => setWithTypes(value === true)}
							/>
							<Label htmlFor={`${id}-types`}>Regenerate types</Label>
						</div>
					)}
					<Button variant="outline" size="sm" asChild>
						<Link to="/">Cancel</Link>
					</Button>
					<Button type="submit" size="sm" loading={saving} title="Ctrl+Enter">
						Create schema
					</Button>
				</div>
			</form>
		</FormContext.Provider>
	);
}

export function NewSchemaPage() {
	const query = useQuery(projectQuery);
	const [created, setCreated] = React.useState<Created>();
	const project = query.data;
	let content: React.ReactNode;
	if (!project) {
		content = query.isError ? (
			<ErrorState error={query.error} onRetry={() => void query.refetch()} />
		) : (
			<Skeleton className="h-64 w-full" />
		);
	} else if (created) {
		content = (
			<Finish
				name={created.name}
				created={created.result}
				project={project}
				withTypes={
					created.withTypes && project.canGenerateTypes && project.canReload
				}
			/>
		);
	} else if (project.config === null) {
		return (
			<NotFound title="This panel was not started with `datrix panel`, so it cannot write files" />
		);
	} else {
		content = <SchemaForm project={project} onCreated={setCreated} />;
	}
	return (
		<>
			<PageHeader
				title="New schema"
				description={
					!created &&
					"Writes a file into your project and adds it to the config."
				}
			/>
			{content}
		</>
	);
}
