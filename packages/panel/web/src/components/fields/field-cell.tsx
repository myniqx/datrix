import {
	type PanelField,
	type PanelSchema,
	SENSITIVE_MASK,
} from "../../../../src/shared/protocol";
import { formatDate, toJson, truncate } from "../../lib/format";
import { findSchema, type Row } from "../../lib/schema";
import { CELL_RELATIONS } from "../../lib/view";
import { CopyButton } from "../copy-button";
import { Badge } from "../ui/badge";
import {
	BooleanBadge,
	FileLink,
	isRow,
	MaskedValue,
	Placeholder,
	RecordLink,
} from "./parts";

const MAX_CHIPS = 3;

function JsonPreview({ value }: { value: unknown }) {
	return (
		<span className="block max-w-72 truncate font-mono text-muted-foreground text-xs">
			{truncate(toJson(value))}
		</span>
	);
}

function TextPreview({ value }: { value: string }) {
	if (value === "") return <Placeholder>empty</Placeholder>;
	return (
		<span
			className="block max-w-80 truncate"
			title={value.length > 40 ? truncate(value, 600) : undefined}
		>
			{truncate(value)}
		</span>
	);
}

function ArrayPreview({ items }: { items: readonly unknown[] }) {
	const simple = items.every(
		(item) => typeof item === "string" || typeof item === "number",
	);
	if (items.length === 0 || !simple) {
		return (
			<span className="text-muted-foreground">
				{items.length} {items.length === 1 ? "item" : "items"}
			</span>
		);
	}
	return (
		<span className="flex items-center gap-1">
			{items.slice(0, MAX_CHIPS).map((item, index) => (
				<Badge key={index} variant="outline">
					{truncate(String(item), 24)}
				</Badge>
			))}
			{items.length > MAX_CHIPS && (
				<span className="text-muted-foreground text-xs">
					+{items.length - MAX_CHIPS}
				</span>
			)}
		</span>
	);
}

function RelationCell({ target, value }: { target: PanelSchema; value: Row }) {
	return target.media ? (
		<FileLink schema={target} row={value} />
	) : (
		<RecordLink schema={target} row={value} />
	);
}

function RelationListCell({
	target,
	rows,
}: {
	target: PanelSchema;
	rows: readonly Row[];
}) {
	if (rows.length === 0) return <Placeholder>none</Placeholder>;
	return (
		<span className="flex items-center gap-3">
			{rows.slice(0, CELL_RELATIONS).map((row) => (
				<RelationCell key={String(row["id"])} target={target} value={row} />
			))}
			{rows.length > CELL_RELATIONS && (
				<span className="text-muted-foreground text-xs">and more</span>
			)}
		</span>
	);
}

/**
 * Value of a field in one line. A value that does not have the type of its
 * field, which a database can always contain, falls through to the end.
 */
export function FieldCell({
	field,
	value,
	schemas,
}: {
	field: PanelField;
	value: unknown;
	schemas: readonly PanelSchema[];
}) {
	if (value === undefined) return null;
	if (value === null) return <Placeholder>null</Placeholder>;
	if (field.sensitive && value === SENSITIVE_MASK) return <MaskedValue />;

	if (field.relation) {
		const target = findSchema(schemas, field.relation.model);
		if (target && Array.isArray(value)) {
			return (
				<RelationListCell
					target={target}
					rows={(value as Row[]).filter(isRow)}
				/>
			);
		}
		if (target && isRow(value)) {
			return <RelationCell target={target} value={value} />;
		}
	}
	if (value instanceof Date) {
		return (
			<time
				className="tabular-nums"
				dateTime={toJson(value).replaceAll('"', "")}
				title={toJson(value).replaceAll('"', "")}
			>
				{formatDate(value)}
			</time>
		);
	}
	if (typeof value === "boolean") return <BooleanBadge value={value} />;
	if (field.type === "json") return <JsonPreview value={value} />;
	if (Array.isArray(value)) return <ArrayPreview items={value} />;
	if (field.type === "enum" && typeof value === "string") {
		return <Badge>{value}</Badge>;
	}
	if (field.type === "uuid" && typeof value === "string") {
		return (
			<span className="flex items-center gap-1 font-mono text-xs" title={value}>
				{value.slice(0, 8)}…
				<CopyButton text={value} label={`Copy ${field.name}`} />
			</span>
		);
	}
	if (typeof value === "number") {
		return <span className="tabular-nums">{String(value)}</span>;
	}
	if (typeof value === "string") return <TextPreview value={value} />;
	return <JsonPreview value={value} />;
}
