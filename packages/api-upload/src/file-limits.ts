/**
 * Limits for files: `allowedMimeTypes` / `maxSize` of an upload, and
 * `allowedTypes` / `maxSize` of the fields files are linked to.
 */

import { DatrixValidationError } from "@datrix/core";
import type {
	Datrix,
	DatrixEntry,
	DatrixId,
	FileFieldOptions,
	NormalizedNestedData,
	NormalizedRelationOperations,
	QueryObject,
	RelationField,
	SchemaDefinition,
} from "@datrix/core";

export function isMimeTypeAllowed(
	mimetype: string,
	allowedTypes: readonly string[],
): boolean {
	return allowedTypes.some(
		(allowed) =>
			allowed === mimetype ||
			allowed === "*" ||
			allowed === "*/*" ||
			(allowed.endsWith("/*") && mimetype.startsWith(allowed.slice(0, -1))),
	);
}

type FileInfo = { readonly mimeType?: unknown; readonly size?: unknown };

/** Why a file does not fit, if it does not */
function findViolation(
	{ mimeType, size }: FileInfo,
	{ allowedTypes, maxSize }: FileFieldOptions,
): string | undefined {
	if (
		allowedTypes?.length &&
		typeof mimeType === "string" &&
		!isMimeTypeAllowed(mimeType, allowedTypes)
	) {
		return `has the type ${mimeType}, allowed: ${allowedTypes.join(", ")}`;
	}
	if (maxSize !== undefined && typeof size === "number" && size > maxSize) {
		return `has ${size} bytes, at most ${maxSize} are allowed`;
	}
	return undefined;
}

/** A field with limits, and where it is in the written data */
interface Target {
	readonly path: string;
	readonly limits: FileFieldOptions;
}

type Data = Readonly<Record<string, unknown>>;
type Relations = Readonly<
	Record<string, NormalizedRelationOperations<DatrixEntry> | undefined>
>;

/**
 * Refuses files that do not fit the field they are linked to, in whatever way
 * the query links them. Needs one query for all files, and none if no field
 * with limits gets one.
 *
 * Files that are not found are left to the database.
 */
export async function checkFileLinks<T extends DatrixEntry>(
	query: QueryObject<T>,
	datrix: Datrix,
	mediaModel: string,
): Promise<void> {
	if (
		query.type !== "insert" &&
		query.type !== "update" &&
		query.type !== "upsert"
	) {
		return;
	}
	const schemas = datrix.getSchemas();
	const root = schemas.getByTableName(query.table)?.schema;
	if (!root) return;

	/** By id, then by path: bulk inserts repeat both */
	const links = new Map<DatrixId, Map<string, Target>>();
	const errors: DatrixValidationError["errors"][number][] = [];
	const report = (path: string, file: string, violation: string): void => {
		errors.push({
			field: path,
			code: "CUSTOM",
			message: `${file} cannot be used for '${path}': it ${violation}`,
		});
	};

	const collect = (
		schema: SchemaDefinition,
		data: Data,
		relations: Relations | undefined,
		prefix: string,
	): void => {
		for (const { name, field, limits } of getRelations(schema, mediaModel)) {
			const path = `${prefix}${name}`;
			const operations = relations?.[name];
			if (limits) {
				const target: Target = { path, limits };
				const ids = [
					...(operations?.connect ?? []),
					...(operations?.set ?? []),
					...(field.kind === "belongsTo" ? [data[field.foreignKey!]] : []),
				] as (DatrixId | null | undefined)[];
				for (const id of ids) {
					if (id === null || id === undefined) continue;
					const targets = links.get(id) ?? new Map<string, Target>();
					links.set(id, targets.set(path, target));
				}
				for (const entry of nestedData(operations)) {
					const violation = findViolation(entry.data as FileInfo, limits);
					if (violation) report(path, "The file", violation);
				}
			}
			const related = operations && schemas.get(field.model);
			if (!related) continue;
			for (const entry of nestedData(operations)) {
				collect(
					related,
					entry.data as Data,
					entry.relations as Relations | undefined,
					`${path}.`,
				);
			}
		}
	};
	for (const data of query.type === "update" ? [query.data] : query.data) {
		collect(root, data as Data, query.relations as Relations | undefined, "");
	}

	if (links.size > 0) {
		// Not context.crud, which would run hooks for this
		const files = (await datrix.raw.findMany(mediaModel, {
			where: { id: { $in: [...links.keys()] } },
			select: ["id", "mimeType", "size"],
		} as never)) as readonly (FileInfo & { readonly id: DatrixId })[];
		for (const file of files) {
			for (const { path, limits } of links.get(file.id)?.values() ?? []) {
				const violation = findViolation(file, limits);
				if (violation) report(path, `File ${file.id}`, violation);
			}
		}
	}
	if (errors.length > 0) {
		throw new DatrixValidationError(
			`Validation failed for ${root.name}: ${errors.map(({ message }) => message).join("; ")}`,
			{ model: root.name, errors },
		);
	}
}

function nestedData(
	operations: NormalizedRelationOperations<DatrixEntry> | undefined,
): readonly NormalizedNestedData<DatrixEntry>[] {
	return [...(operations?.create ?? []), ...(operations?.update ?? [])];
}

interface Relation {
	readonly name: string;
	readonly field: RelationField;
	/** Only for files, and if there are any */
	readonly limits: FileFieldOptions | undefined;
}

const relationsOf = new WeakMap<SchemaDefinition, readonly Relation[]>();

function getRelations(
	schema: SchemaDefinition,
	mediaModel: string,
): readonly Relation[] {
	let relations = relationsOf.get(schema);
	if (!relations) {
		relations = Object.entries(schema.fields).flatMap(([name, field]) => {
			if (field.type !== "relation") return [];
			const { allowedTypes, maxSize } = field.fileOptions ?? {};
			const isLimited =
				field.model === mediaModel &&
				((allowedTypes?.length ?? 0) > 0 || maxSize !== undefined);
			return [
				{ name, field, limits: isLimited ? field.fileOptions : undefined },
			];
		});
		relationsOf.set(schema, relations);
	}
	return relations;
}
