import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Circle, CircleCheck, TriangleAlert } from "lucide-react";
import * as React from "react";
import type {
	ProjectStatus,
	SchemaCreated,
	TypesOutcome,
} from "../../../../src/shared/protocol";
import { callAction } from "../../lib/client";
import { refreshAll, reloadConfig } from "../../lib/project";
import { schemasQuery } from "../../lib/queries";
import { findSchema } from "../../lib/schema";
import { LeaveDialog } from "../leave-dialog";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { ManualLines } from "./preview";

type Phase =
	/** The user adds the schema to the config */
	| { readonly at: "add"; readonly error?: string }
	| { readonly at: "reload"; readonly error?: string }
	| {
			readonly at: "types";
			readonly choose?: Extract<TypesOutcome, { status: "choose" }>;
			readonly error?: string;
	  }
	/** This panel cannot load the config again */
	| { readonly at: "restart" };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

function Step({
	state,
	title,
	children,
}: {
	state: "done" | "running" | "waiting" | "attention";
	title: React.ReactNode;
	children?: React.ReactNode;
}) {
	return (
		<li
			data-state={state}
			className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5 gap-y-3 text-sm"
		>
			<span className="flex h-5 items-center justify-center [&>svg]:size-4">
				{state === "done" && <CircleCheck className="text-success" />}
				{state === "running" && <Spinner />}
				{state === "waiting" && <Circle className="text-muted-foreground" />}
				{state === "attention" && <TriangleAlert className="text-warning" />}
			</span>
			<span
				className={
					state === "waiting" ? "text-muted-foreground" : "break-words"
				}
			>
				{title}
			</span>
			{children && (
				<div className="col-start-2 grid grid-cols-[minmax(0,1fr)] gap-3 pb-1">
					{children}
				</div>
			)}
		</li>
	);
}

function ErrorText({ title, text }: { title: string; text: string }) {
	return (
		<Alert variant="destructive" data-testid="finish-error">
			<TriangleAlert />
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription className="whitespace-pre-wrap break-words">
				{text}
			</AlertDescription>
		</Alert>
	);
}

function TypesFile({
	choose,
	onChoose,
}: {
	choose: Extract<TypesOutcome, { status: "choose" }>;
	onChoose: (path: string) => void;
}) {
	const id = React.useId();
	const [path, setPath] = React.useState(choose.suggestion);
	return (
		<form
			className="grid max-w-xl grid-cols-[minmax(0,1fr)] gap-1.5"
			onSubmit={(event) => {
				event.preventDefault();
				onChoose(path);
			}}
		>
			<Label htmlFor={id}>File for the types</Label>
			<div className="flex flex-wrap gap-2">
				<Input
					id={id}
					className="min-w-48 flex-1 font-mono text-[13px]"
					autoComplete="off"
					spellCheck={false}
					list={`${id}-files`}
					value={path}
					onChange={(event) => setPath(event.target.value)}
				/>
				<datalist id={`${id}-files`}>
					{choose.files.map((file) => (
						<option key={file} value={file} />
					))}
				</datalist>
				<Button type="submit" disabled={path.trim() === ""}>
					Generate
				</Button>
			</div>
			<p className="break-words text-muted-foreground text-xs">
				{choose.files.length > 0
					? `Found: ${choose.files.join(", ")}`
					: "This project has no generated types yet."}
				{!choose.complete && " The project is too large to be searched fully."}
			</p>
		</form>
	);
}

/** From the created file to the page where its table is migrated */
export function Finish({
	name,
	created,
	project,
	withTypes,
}: {
	name: string;
	created: SchemaCreated;
	project: ProjectStatus;
	withTypes: boolean;
}) {
	const client = useQueryClient();
	const navigate = useNavigate();
	const { list } = created;
	const [phase, setPhase] = React.useState<Phase>(
		list.kind === "manual"
			? { at: "add" }
			: { at: project.canReload ? "reload" : "restart" },
	);
	const mounted = React.useRef(false);

	const openMigrate = () =>
		void navigate({ to: "/migrate", search: { created: name }, replace: true });

	const generate = async (path?: string) => {
		setPhase({ at: "types" });
		try {
			const outcome = await (path === undefined
				? callAction("project.types")
				: callAction("project.types", path));
			if (!mounted.current) return;
			if (outcome.status === "choose") {
				setPhase({ at: "types", choose: outcome });
			} else openMigrate();
		} catch (error) {
			setPhase({
				at: "types",
				error: messageOf(error),
				...(path !== undefined && {
					choose: {
						status: "choose",
						files: [],
						suggestion: path,
						complete: true,
					},
				}),
			});
		}
	};

	const reload = async () => {
		setPhase({ at: "reload" });
		try {
			await reloadConfig();
			await refreshAll(client);
		} catch (error) {
			setPhase({ at: "reload", error: messageOf(error) });
			return;
		}
		if (!mounted.current) return;
		const schemas = client.getQueryData(schemasQuery.queryKey) ?? [];
		if (!findSchema(schemas, name)) {
			const error = `The config was loaded, but it has no schema '${name}'.`;
			setPhase({ at: list.kind === "manual" ? "add" : "reload", error });
		} else if (withTypes) {
			await generate();
		} else openMigrate();
	};

	const started = React.useRef(false);
	React.useEffect(() => {
		mounted.current = true;
		if (!started.current && phase.at === "reload") {
			started.current = true;
			void reload();
		}
		return () => {
			mounted.current = false;
		};
		// Only once: everything after that is started by a button
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const error = "error" in phase ? phase.error : undefined;
	const code = (text: string) => (
		<code className="break-all font-mono text-[13px]">{text}</code>
	);
	return (
		<Card data-testid="finish">
			<LeaveDialog
				blocked={() => phase.at === "add" || phase.at === "reload"}
				title="Leave before the schema is ready?"
				description="The file was created, but the panel does not know the schema yet. It appears after the next start of the panel."
				stay="Stay"
			/>
			<CardHeader>
				<CardTitle className="break-words">Schema {name}</CardTitle>
			</CardHeader>
			<CardContent>
				<ol className="grid grid-cols-[minmax(0,1fr)] gap-3" aria-live="polite">
					<Step state="done" title={<>Created {code(created.file)}</>} />
					{list.kind === "edit" ? (
						<Step state="done" title={<>Added it to {code(list.file)}</>} />
					) : phase.at === "add" ? (
						<Step
							state="attention"
							title="I created the file, add it to your config yourself"
						>
							{error !== undefined && (
								<ErrorText title="Not added yet" text={error} />
							)}
							<ManualLines list={list} />
							<div>
								<Button
									size="sm"
									onClick={() =>
										project.canReload
											? void reload()
											: setPhase({ at: "restart" })
									}
								>
									I added it
								</Button>
							</div>
						</Step>
					) : (
						<Step state="done" title={<>You added it to {code(list.file)}</>} />
					)}
					{phase.at === "restart" ? (
						<Step
							state="attention"
							title="Restart the panel to see the schema, then open Migrate to create its table."
						/>
					) : (
						<Step
							state={
								phase.at === "add"
									? "waiting"
									: phase.at === "types"
										? "done"
										: error === undefined
											? "running"
											: "attention"
							}
							title={
								phase.at === "reload" && error === undefined
									? "Loading the config again. This can take a few seconds."
									: "Load the config again"
							}
						>
							{phase.at === "reload" && error !== undefined && (
								<>
									<ErrorText title="The config was not loaded" text={error} />
									<p className="text-muted-foreground">
										The panel goes on with the previous config. Correct the
										problem and try again.
									</p>
									{list.kind === "manual" && <ManualLines list={list} />}
									<div>
										<Button size="sm" onClick={() => void reload()}>
											Try again
										</Button>
									</div>
								</>
							)}
						</Step>
					)}
					{withTypes && phase.at !== "restart" && (
						<Step
							state={
								phase.at !== "types"
									? "waiting"
									: phase.choose || error !== undefined
										? "attention"
										: "running"
							}
							title="Regenerate the types"
						>
							{phase.at === "types" &&
								(phase.choose || error !== undefined) && (
									<>
										{error !== undefined && (
											<ErrorText
												title="The types were not written"
												text={error}
											/>
										)}
										{phase.choose && (
											<TypesFile
												key={phase.choose.suggestion}
												choose={phase.choose}
												onChoose={(path) => void generate(path)}
											/>
										)}
										<div className="flex gap-2">
											{!phase.choose && (
												<Button size="sm" onClick={() => void generate()}>
													Try again
												</Button>
											)}
											<Button variant="outline" size="sm" onClick={openMigrate}>
												Continue without types
											</Button>
										</div>
									</>
								)}
						</Step>
					)}
					{phase.at !== "restart" && (
						<Step
							state="waiting"
							title="Then you check and apply the migration that creates the table"
						/>
					)}
				</ol>
			</CardContent>
		</Card>
	);
}
