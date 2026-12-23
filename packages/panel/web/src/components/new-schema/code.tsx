/** Source code in the colors of the JSON values. Always as text nodes. */

import * as React from "react";
import type { DiffLine } from "../../../../src/shared/protocol";
import { cn } from "../../lib/cn";
import { type CodeKind, codeTokens } from "../../lib/code";
import { CopyButton } from "../copy-button";
import { jsonColors } from "../fields/json-view";

const codeColors: Readonly<Record<CodeKind, string | undefined>> = {
	keyword: jsonColors.boolean,
	key: jsonColors.key,
	string: jsonColors.string,
	number: jsonColors.number,
	comment: jsonColors.null,
	punctuation: jsonColors.punctuation,
	text: undefined,
};

function Code({ source }: { source: string }) {
	const tokens = React.useMemo(() => codeTokens(source), [source]);
	return tokens.map(({ kind, text }, index) => {
		const color = codeColors[kind];
		return color === undefined ? (
			text
		) : (
			<span key={index} className={color}>
				{text}
			</span>
		);
	});
}

const boxClass =
	"overflow-x-auto rounded-md border bg-muted/60 font-mono text-xs leading-5 outline-none [tab-size:2] focus-visible:ring-[3px] focus-visible:ring-ring/40";

export function CodeBlock({
	source,
	label,
	className,
}: {
	source: string;
	/** What it is, for the button and for screen readers */
	label: string;
	className?: string;
}) {
	return (
		<div className="relative min-w-0">
			<pre
				// Can be scrolled with the keyboard
				tabIndex={0}
				aria-label={label}
				className={cn(boxClass, "py-2.5 pr-10 pl-3", className)}
			>
				<Code source={source} />
			</pre>
			<CopyButton
				text={source}
				label={`Copy ${label}`}
				className="absolute top-1.5 right-1.5 bg-card"
			/>
		</div>
	);
}

const SIGNS = { same: " ", add: "+", remove: "-" } as const;

export function Diff({
	lines,
	label,
}: {
	lines: readonly DiffLine[];
	label: string;
}) {
	return (
		<pre tabIndex={0} aria-label={label} className={cn(boxClass, "py-1.5")}>
			<div className="w-max min-w-full">
				{lines.map(({ kind, line, text }, index) => {
					const before = lines
						.slice(0, index)
						.reverse()
						.find((other) => other.kind !== "remove");
					const isGap =
						kind !== "remove" && before !== undefined && line > before.line + 1;
					return (
						<React.Fragment key={index}>
							{isGap && <div className="px-3 text-muted-foreground">⋯</div>}
							<div
								data-kind={kind}
								className={cn(
									"flex pr-3",
									kind === "add" && "bg-success/12",
									kind === "remove" && "bg-destructive/12",
								)}
							>
								<span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">
									{line}
								</span>
								<span
									className={cn(
										"w-4 shrink-0 select-none",
										kind === "add" && "text-success",
										kind === "remove" && "text-destructive",
									)}
								>
									{SIGNS[kind]}
								</span>
								<span>
									<Code source={text} />
								</span>
							</div>
						</React.Fragment>
					);
				})}
			</div>
		</pre>
	);
}
