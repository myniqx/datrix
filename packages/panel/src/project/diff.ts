import type { DiffLine } from "../shared/protocol";
import { applyInsertions, type Insertion } from "./schema-list";

const CONTEXT = 3;

/** The changed lines with a few around them */
export function diffInsertions(
	source: string,
	insertions: readonly Insertion[],
): readonly DiffLine[] {
	const lines: DiffLine[] = [];
	let start = 0;
	let oldNumber = 0;
	let newNumber = 0;

	for (const part of source.split(/(?<=\n)/)) {
		const end = start + part.length;
		const isLast = end === source.length;
		const text = part.replace(/\r?\n$/, "");
		const inside = insertions.filter(
			({ position }) =>
				position >= start && (position < end || (isLast && position === end)),
		);
		const changed = applyInsertions(
			text,
			inside.map((item) => ({ ...item, position: item.position - start })),
		).split(/\r?\n/);
		oldNumber++;

		const kept = changed.indexOf(text);
		if (kept === -1) {
			lines.push({ kind: "remove", line: oldNumber, text });
		}
		changed.forEach((line, index) => {
			newNumber++;
			lines.push({
				kind: index === kept ? "same" : "add",
				line: newNumber,
				text: line,
			});
		});
		start = end;
	}

	const near = (index: number): boolean =>
		lines
			.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1)
			.some(({ kind }) => kind !== "same");
	return lines.filter((_, index) => near(index));
}
