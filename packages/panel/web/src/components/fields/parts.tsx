/** Pieces shared by the table cell and the detail view of a field */

import { Link } from "@tanstack/react-router";
import { File as FileIcon, Image as ImageIcon, Lock } from "lucide-react";
import * as React from "react";
import type { PanelSchema } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { recordImage, recordLabel } from "../../lib/display";
import { recordId, type Row } from "../../lib/schema";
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

/**
 * Image of a record in a box of a fixed size, or an icon without one: a file
 * that is no image, no value, an address that cannot be loaded.
 */
export function Thumbnail({
	schema,
	row,
	size,
	className,
}: {
	schema: PanelSchema;
	row: Row;
	/** Width in pixels the image is shown with */
	size: number;
	className?: string;
}) {
	const { url, refused } = recordImage(schema, row, size * 2);
	const [failedUrl, setFailedUrl] = React.useState<string>();
	const Icon = schema.media ? FileIcon : ImageIcon;
	return (
		<span
			data-testid="thumbnail"
			title={
				refused === undefined
					? undefined
					: `Images from ${refused} are not loaded. Name the host in display.image of the schema.`
			}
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
					decoding="async"
					referrerPolicy="no-referrer"
					className="size-full object-cover"
					onError={() => setFailedUrl(url)}
				/>
			) : (
				<Icon className="size-4" />
			)}
		</span>
	);
}

/** Title of the page of a record */
export function RecordTitle({
	schema,
	row,
	prefix,
}: {
	schema: PanelSchema;
	row: Row;
	prefix?: string;
}) {
	return (
		<span className="flex min-w-0 items-center gap-2">
			{schema.image && (
				<Thumbnail schema={schema} row={row} size={28} className="size-7" />
			)}
			<span className="truncate">
				{prefix}
				{recordLabel(schema, row)}
			</span>
		</span>
	);
}

/** Name of a related record, with its image if the schema has one */
export function RecordLink({
	schema,
	row,
	className,
}: {
	schema: PanelSchema;
	row: Row;
	/** For the name */
	className?: string;
}) {
	const id = recordId(row);
	const label = (
		<span className={cn("max-w-60 truncate", className)}>
			{recordLabel(schema, row)}
		</span>
	);
	const content = schema.image ? (
		<>
			<Thumbnail schema={schema} row={row} size={28} className="size-7" />
			{label}
		</>
	) : (
		label
	);
	const layout =
		"inline-flex min-w-0 max-w-full items-center gap-2 align-middle";
	if (id === undefined) return <span className={layout}>{content}</span>;
	return (
		<Link
			to="/data/$model/$id"
			params={{ model: schema.name, id: String(id) }}
			title={`${schema.name} #${id}`}
			className={cn(linkClass, layout)}
		>
			{content}
		</Link>
	);
}
