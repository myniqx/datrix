/**
 * Null handling of field conditions — shared by the SQL adapters.
 *
 * In SQL a comparison with NULL is neither true nor false, and stays so under
 * NOT. In Datrix a record without a value does not match a filter, so it
 * matches the negation of that filter.
 */

const NULL_CHECKS: ReadonlySet<string> = new Set([
	"$null",
	"$notNull",
	"$exists",
]);

const NEGATIVE_OPERATORS: ReadonlySet<string> = new Set([
	"$ne",
	"$nin",
	"$notContains",
]);

export interface FieldConditionOptions {
	/** Escaped column, with its table alias */
	readonly column: string;
	readonly operator: string;
	readonly value: unknown;
	/** Whether the column can be NULL; true if unknown */
	readonly nullable: boolean;
	/** Inside `$not`, where the condition must not become NULL */
	readonly negated: boolean;
	/**
	 * The column is a foreign key that stands for the id of the related record
	 * (`{ team: { id: { $ne: 5 } } }`): without one, only a null check matches.
	 */
	readonly requireRelated?: boolean;
	/** SQL of the operator; a list never contains null here */
	readonly translate: (value: unknown) => string;
}

/**
 * Condition for one operator on a column. The null checks are separate terms
 * next to the plain comparison, which can still use an index.
 */
export function buildFieldCondition(options: FieldConditionOptions): string {
	const { column, operator, nullable, negated, requireRelated, translate } =
		options;
	const isNull = `${column} IS NULL`;
	const isNotNull = `${column} IS NOT NULL`;
	let { value } = options;

	if (Array.isArray(value) && (operator === "$in" || operator === "$nin")) {
		const values = value.filter((item) => item !== null && item !== undefined);
		const hasNull = values.length < value.length;
		if (requireRelated) {
			if (operator === "$nin" && values.length === 0) return isNotNull;
		} else if (hasNull) {
			const check = operator === "$in" ? isNull : isNotNull;
			if (values.length === 0) return check;
			const joint = operator === "$in" ? "OR" : "AND";
			return `(${translate(values)} ${joint} ${check})`;
		}
		// Always true or always false
		if (values.length === 0) return translate(values);
		value = values;
	}

	const condition = translate(value);
	if (value === null || NULL_CHECKS.has(operator) || !nullable) {
		return condition;
	}
	if (NEGATIVE_OPERATORS.has(operator) && !requireRelated) {
		return `(${condition} OR ${isNull})`;
	}
	return negated ? `(${condition} AND ${isNotNull})` : condition;
}
