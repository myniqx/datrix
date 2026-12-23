/** JSON values in color. Always as text nodes, never as HTML. */

import { ChevronRight } from "lucide-react";
import * as React from "react";
import { cn } from "../../lib/cn";
import { formatCount, toJson } from "../../lib/format";
import {
	initiallyOpen,
	JSON_PAGE,
	JSON_TEXT,
	type JsonKind,
	jsonKeys,
	jsonLine,
	jsonNode,
	jsonText,
} from "../../lib/json";
import { CopyButton } from "../copy-button";

export const jsonColors: Readonly<Record<JsonKind, string>> = {
	key: "text-highlight",
	string: "text-success",
	number: "text-warning",
	boolean: "text-primary",
	null: "text-muted-foreground italic",
	punctuation: "text-muted-foreground",
};

/** One line that is cut off */
export function JsonLine({ value }: { value: unknown }) {
	return (
		<span
			data-testid="json-line"
			className="block max-w-72 truncate font-mono text-xs"
		>
			{jsonLine(value).map(({ kind, text }, index) => (
				<span key={index} className={jsonColors[kind]}>
					{text}
				</span>
			))}
		</span>
	);
}

function Punctuation({ children }: { children: React.ReactNode }) {
	return <span className={jsonColors.punctuation}>{children}</span>;
}

const moreClass =
	"cursor-pointer rounded-sm font-sans text-highlight outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40";

function SimpleValue({ kind, value }: { kind: JsonKind; value: unknown }) {
	const [limit, setLimit] = React.useState(JSON_TEXT);
	const rest = typeof value === "string" ? value.length - limit : 0;
	return (
		<>
			<span className={jsonColors[kind]}>{jsonText(value, limit)}</span>
			{rest > 0 && (
				<>
					{" "}
					<button
						type="button"
						className={moreClass}
						// In larger and larger steps, never everything at once
						onClick={() => setLimit(limit * 5)}
					>
						{formatCount(rest)} more characters
					</button>
				</>
			)}
		</>
	);
}

/** A value with its name, and what is in it when it is open */
function JsonEntry({
	name,
	value,
	open: initial,
	comma,
}: {
	name?: string | undefined;
	value: unknown;
	open: ReadonlySet<unknown>;
	comma: boolean;
}) {
	const [open, setOpen] = React.useState(() => initial.has(value));
	const [shown, setShown] = React.useState(JSON_PAGE);
	const node = jsonNode(value);
	const label = name !== undefined && (
		<>
			<span className={jsonColors.key}>{jsonText(name, JSON_TEXT)}</span>
			<Punctuation>: </Punctuation>
		</>
	);
	const end = comma && <Punctuation>,</Punctuation>;

	if ("kind" in node) {
		return (
			<div>
				{label}
				<SimpleValue kind={node.kind} value={node.value} />
				{end}
			</div>
		);
	}
	const isList = "list" in node;
	const keys = isList ? undefined : jsonKeys(node.object);
	const size = keys?.length ?? (isList ? node.list.length : 0);
	const [before, after] = isList ? "[]" : "{}";
	if (size === 0) {
		return (
			<div>
				{label}
				<Punctuation>
					{before}
					{after}
				</Punctuation>
				{end}
			</div>
		);
	}
	const count = isList
		? `${formatCount(size)} ${size === 1 ? "item" : "items"}`
		: `${formatCount(size)} ${size === 1 ? "key" : "keys"}`;
	return (
		<div>
			<button
				type="button"
				aria-expanded={open}
				aria-label={`${name ?? (isList ? "List" : "Object")}, ${count}`}
				onClick={() => setOpen(!open)}
				className="-ml-4 inline-flex size-4 cursor-pointer select-none items-center justify-center rounded-sm align-middle text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
			>
				<ChevronRight
					className={cn("size-3 transition-transform", open && "rotate-90")}
				/>
			</button>
			{label}
			<Punctuation>{before}</Punctuation>
			{open ? (
				<>
					<div className="pl-4">
						{Array.from({ length: Math.min(size, shown) }, (_, index) => {
							const key = keys?.[index];
							return (
								<JsonEntry
									key={key ?? index}
									name={key}
									value={isList ? node.list[index] : node.object[key as string]}
									open={initial}
									comma={index < size - 1}
								/>
							);
						})}
						{size > shown && (
							<button
								type="button"
								className={moreClass}
								onClick={() => setShown(shown + JSON_PAGE)}
							>
								{formatCount(size - shown)} more
							</button>
						)}
					</div>
					<Punctuation>{after}</Punctuation>
				</>
			) : (
				<Punctuation>…{after}</Punctuation>
			)}
			{end}
			{!open && (
				<span className="select-none font-sans text-muted-foreground/80">
					{" "}
					{count}
				</span>
			)}
		</div>
	);
}

/** Formatted value whose objects and lists can be closed */
export function JsonTree({ value }: { value: unknown }) {
	const open = React.useMemo(() => initiallyOpen(value), [value]);
	return (
		<div className="flex w-full min-w-0 items-start gap-1">
			<div
				data-testid="json-tree"
				className="max-h-96 w-full min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/50 py-2 pr-3 pl-6 font-mono text-xs leading-5"
			>
				<JsonEntry value={value} open={open} comma={false} />
			</div>
			<CopyButton text={() => toJson(value, 2)} />
		</div>
	);
}
