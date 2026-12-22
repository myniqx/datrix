/** Pieces shared by the table cell and the detail view of a field */

import { Link } from "@tanstack/react-router";
import { File as FileIcon, Lock } from "lucide-react";
import * as React from "react";
import type { PanelSchema } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { recordId, recordLabel, type Row } from "../../lib/schema";
import { Badge } from "../ui/badge";

export const linkClass =
	"rounded-sm text-highlight outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40";

export function Placeholder({ children }: { children: React.ReactNode }) {
	return (
		<span className="font-mono text-muted-foreground/70 text-xs">
			{children}
		</span>
	);
}

export function MaskedValue() {
	return (
		<span
			className="inline-flex items-center gap-1.5 align-middle text-muted-foreground text-xs"
			title="The value of a sensitive field is not shown"
		>
			<Lock className="size-3" />
			hidden
		</span>
	);
}

export function BooleanBadge({ value }: { value: boolean }) {
	return (
		<Badge variant={value ? "success" : "neutral"} dot>
			{String(value)}
		</Badge>
	);
}

export function isRow(value: unknown): value is Row {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		!(value instanceof Date)
	);
}

export function RecordLink({
	schema,
	row,
	className,
}: {
	schema: PanelSchema;
	row: Row;
	className?: string;
}) {
	const id = recordId(row);
	const label = recordLabel(schema, row);
	if (id === undefined) return label;
	return (
		<Link
			to="/data/$model/$id"
			params={{ model: schema.name, id: String(id) }}
			title={`${schema.name} #${id}`}
			className={cn(
				linkClass,
				"inline-block max-w-60 truncate align-middle",
				className,
			)}
		>
			{label}
		</Link>
	);
}

/** Address the browser can open; a relative one belongs to the user's app */
export function fileUrl(value: Row): string | undefined {
	const { url } = value;
	return typeof url === "string" && /^https?:\/\//i.test(url) ? url : undefined;
}

/** Smallest variant that is still sharp at `width`, otherwise the original */
function imageUrl(row: Row, width: number): string | undefined {
	const variants = isRow(row["variants"]) ? Object.values(row["variants"]) : [];
	const [variant] = variants
		.filter(isRow)
		.filter((item) => Number(item["width"]) >= width && fileUrl(item))
		.sort((a, b) => Number(a["width"]) - Number(b["width"]));
	return fileUrl(variant ?? row);
}

/** Image of a media record, an icon for other files and unreachable images */
export function Thumbnail({
	row,
	size,
	className,
}: {
	row: Row;
	/** Width in pixels the image is shown with */
	size: number;
	className?: string;
}) {
	const isImage = String(row["mimeType"]).startsWith("image/");
	const url = isImage ? imageUrl(row, size * 2) : undefined;
	const [failedUrl, setFailedUrl] = React.useState<string>();
	return (
		<span
			className={cn(
				"flex shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted text-muted-foreground",
				className,
			)}
		>
			{url !== undefined && url !== failedUrl ? (
				<img
					src={url}
					alt=""
					loading="lazy"
					className="size-full object-cover"
					onError={() => setFailedUrl(url)}
				/>
			) : (
				<FileIcon className="size-4" />
			)}
		</span>
	);
}

export function fileName(row: Row): string {
	const name = row["originalName"] ?? row["filename"];
	return typeof name === "string" && name !== ""
		? name
		: `#${String(row["id"])}`;
}

export function FileLink({ schema, row }: { schema: PanelSchema; row: Row }) {
	const id = recordId(row);
	const content = (
		<>
			<Thumbnail row={row} size={28} className="size-7" />
			<span className="max-w-40 truncate">{fileName(row)}</span>
		</>
	);
	const className = "inline-flex items-center gap-2 align-middle";
	if (id === undefined) return <span className={className}>{content}</span>;
	return (
		<Link
			to="/data/$model/$id"
			params={{ model: schema.name, id: String(id) }}
			className={cn(linkClass, className)}
		>
			{content}
		</Link>
	);
}
