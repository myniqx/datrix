import type {
	SchemaListChange,
	SchemaPreview,
} from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "../ui/card";
import { CodeBlock, Diff } from "./code";

const path = (text: string) => (
	<code className="break-all font-mono text-[13px] text-foreground">
		{text}
	</code>
);

/** Lines for a project whose list of schemas the panel does not recognize */
export function ManualLines({
	list,
}: {
	list: Extract<SchemaListChange, { kind: "manual" }>;
}) {
	return (
		<ol className="grid list-decimal grid-cols-[minmax(0,1fr)] gap-3 pl-5 text-sm">
			<li className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
				<span>Import it at the top of {path(list.file)}:</span>
				<CodeBlock source={list.import} label="the import" />
			</li>
			<li className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
				<span>Add it to {path("schemas")}:</span>
				<CodeBlock source={list.entry} label="the entry" />
			</li>
		</ol>
	);
}

export function Preview({
	preview,
	outdated,
	hint,
}: {
	preview: SchemaPreview | undefined;
	/** The form has changed since */
	outdated: boolean;
	/** Why there is no new preview */
	hint: string | undefined;
}) {
	return (
		<Card data-testid="preview">
			<CardHeader>
				<CardTitle>Preview</CardTitle>
				<CardDescription>
					Nothing is written before you create the schema.
				</CardDescription>
			</CardHeader>
			<CardContent
				className="grid grid-cols-[minmax(0,1fr)] gap-5"
				aria-busy={outdated}
			>
				{hint !== undefined && (
					<p
						role="status"
						data-testid="preview-hint"
						className="break-words text-muted-foreground text-sm"
					>
						{hint}
					</p>
				)}
				{preview && (
					<div
						className={cn(
							"grid grid-cols-[minmax(0,1fr)] gap-5 transition-opacity",
							hint !== undefined && "opacity-50",
						)}
					>
						<section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
							<h3 className="text-sm">New file {path(preview.file)}</h3>
							<CodeBlock
								source={preview.source}
								label={`the content of ${preview.file}`}
								className="max-h-[28rem] overflow-y-auto"
							/>
						</section>
						<section className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
							{preview.list.kind === "edit" ? (
								<>
									<h3 className="text-sm">
										Changes in {path(preview.list.file)}
									</h3>
									<Diff
										lines={preview.list.diff}
										label={`Changes in ${preview.list.file}`}
									/>
								</>
							) : (
								<>
									<h3 className="text-sm">
										The panel does not recognize how this project lists its
										schemas. It creates the file, and you add it:
									</h3>
									<ManualLines list={preview.list} />
								</>
							)}
						</section>
					</div>
				)}
			</CardContent>
		</Card>
	);
}
