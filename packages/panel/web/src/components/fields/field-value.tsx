import {
	type PanelField,
	type PanelSchema,
	SENSITIVE_MASK,
} from "../../../../src/shared/protocol";
import { formatDate, toJson } from "../../lib/format";
import { findSchema } from "../../lib/schema";
import { CopyButton } from "../copy-button";
import { Badge } from "../ui/badge";
import { FieldCell } from "./field-cell";
import { FileLink, isRow, Placeholder, RecordLink } from "./parts";

const blockClass =
	"max-h-96 w-full min-w-0 overflow-auto rounded-md border bg-muted/50 px-3 py-2";

function JsonBlock({ value }: { value: unknown }) {
	const text = toJson(value, 2);
	return (
		<div className="flex w-full min-w-0 items-start gap-1">
			<pre className={`${blockClass} font-mono text-xs leading-5`}>{text}</pre>
			<CopyButton text={text} />
		</div>
	);
}

function TextValue({ text }: { text: string }) {
	if (text === "") return <Placeholder>empty</Placeholder>;
	const long = text.length > 200 || text.includes("\n");
	return (
		<div className="flex min-w-0 items-start gap-1">
			<p
				className={
					long
						? `${blockClass} whitespace-pre-wrap break-words`
						: "min-w-0 whitespace-pre-wrap break-words py-0.5"
				}
			>
				{text}
			</p>
			<CopyButton text={text} />
		</div>
	);
}

/** Whole value of a field, for the page of a record */
export function FieldValue({
	field,
	value,
	schemas,
}: {
	field: PanelField;
	value: unknown;
	schemas: readonly PanelSchema[];
}) {
	const special =
		value === undefined ||
		value === null ||
		(field.sensitive && value === SENSITIVE_MASK);

	if (!special) {
		const target = field.relation && findSchema(schemas, field.relation.model);
		if (target && isRow(value)) {
			return (
				<span className="flex min-w-0 flex-wrap items-center gap-2">
					{target.media ? (
						<FileLink schema={target} row={value} />
					) : (
						<RecordLink
							schema={target}
							row={value}
							className="max-w-full whitespace-normal break-words"
						/>
					)}
					<span className="text-muted-foreground text-xs">
						{target.name} #{String(value["id"])}
					</span>
				</span>
			);
		}
		if (value instanceof Date) {
			return (
				<span className="flex flex-wrap items-baseline gap-x-3 tabular-nums">
					{formatDate(value)}
					<span className="font-mono text-muted-foreground text-xs">
						{toJson(value).replaceAll('"', "")}
					</span>
				</span>
			);
		}
		if (Array.isArray(value) && field.type === "array") {
			const simple = value.every(
				(item) => typeof item === "string" || typeof item === "number",
			);
			if (value.length > 0 && simple) {
				return (
					<span className="flex min-w-0 flex-wrap gap-1.5">
						{value.map((item, index) => (
							<Badge
								key={index}
								variant="outline"
								className="max-w-full shrink whitespace-pre-wrap break-all"
							>
								{String(item)}
							</Badge>
						))}
					</span>
				);
			}
		}
		if (field.type === "json" || (typeof value === "object" && value)) {
			return <JsonBlock value={value} />;
		}
		if (field.type === "uuid" && typeof value === "string") {
			return (
				<span className="flex min-w-0 items-center gap-1 break-all font-mono text-[13px]">
					{value}
					<CopyButton text={value} />
				</span>
			);
		}
		if (field.type === "string" && typeof value === "string") {
			return <TextValue text={value} />;
		}
	}
	return <FieldCell field={field} value={value} schemas={schemas} />;
}
