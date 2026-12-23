/**
 * Converts a database to the configured idType (int ↔ uuid), for `migrate` and
 * the panel. A zip backup is taken first (restorable with `datrix import`), and
 * the old → new id mapping is written next to it.
 */

import fs from "node:fs/promises";
import path from "node:path";
import type { IdTypeMigrationResult, MigrationSession } from "@datrix/core";
import type { IdConversion } from "@datrix/panel";
import { ZipImportReader } from "../export-import/zip-reader";
import { ZipExportWriter } from "../export-import/zip-writer";
import { CLIError } from "../types";
import { formatError } from "../utils/logger";

type Files = Pick<IdConversion, "backupPath" | "mappingPath">;

/** Files in the working directory, named after the current time */
export function idConversionFiles(): Files {
	const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
	return {
		backupPath: path.resolve(`datrix-idtype-backup_${timestamp}.zip`),
		mappingPath: path.resolve(`datrix-idtype-mapping_${timestamp}.json`),
	};
}

export async function convertIds(
	session: MigrationSession,
	{ backupPath, mappingPath }: Files = idConversionFiles(),
	verbose = false,
): Promise<IdConversion> {
	let result: IdTypeMigrationResult;
	try {
		result = await session.applyIdTypeChange({
			backup: new ZipExportWriter(backupPath, verbose),
			openBackup: () => new ZipImportReader(backupPath, verbose),
		});
	} catch (error) {
		throw new CLIError(
			`Failed to convert ids: ${formatError(error)}. ` +
				`If a backup was written, restore it with: datrix import ${backupPath}`,
			"EXECUTION_ERROR",
			error,
		);
	}

	const { change, mapping, nulledReferences, droppedJunctionRows } = result;
	await fs.writeFile(
		mappingPath,
		JSON.stringify({ ...change, tables: mapping }, null, 2),
		"utf-8",
	);
	return {
		...change,
		backupPath,
		mappingPath,
		tables: Object.fromEntries(
			Object.entries(mapping).map(([table, ids]) => [
				table,
				Object.keys(ids).length,
			]),
		),
		nulledReferences,
		droppedJunctionRows,
	};
}
