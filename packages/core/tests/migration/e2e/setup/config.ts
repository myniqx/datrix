/**
 * Migration E2E Test Configuration
 *
 * Creates Datrix instances for migration testing.
 */

import { defineConfig, Datrix } from "@datrix/core";
import type { DatrixConfig, DatrixPlugin } from "@datrix/core";
import type { SchemaDefinition } from "@datrix/core";
import path from "node:path";
import { getRunId, getTestEnv } from "./adapter";

/**
 * Create test configuration with given schemas
 *
 * @param tmpDir - Temporary directory for test data
 * @param schemas - Schemas to register
 * @returns Datrix factory function
 */
export async function createTestConfig(
	tmpDir: string,
	schemas: readonly SchemaDefinition[],
	skipCreate = false,
	plugins: readonly DatrixPlugin[] = [],
): Promise<() => Promise<Datrix>> {
	const { adapter, idType } = await getTestEnv(tmpDir, { skipCreate });

	return defineConfig(() => {
		const config: DatrixConfig = {
			adapter,
			idType,
			schemas: [...schemas],
			plugins: [...plugins],
			migration: {
				modelName: "_datrix_migration",
			},
		};

		return config;
	});
}

/**
 * Create and initialize Datrix with given schemas
 *
 * @param tmpDir - Temporary directory for test data
 * @param schemas - Schemas to register
 * @param options - Options (skipCreate: skip database drop/recreate)
 * @returns Initialized Datrix instance
 */
export async function createDatrixWithSchemas(
	tmpDir: string,
	schemas: readonly SchemaDefinition[],
	skipCreate = false,
	plugins: readonly DatrixPlugin[] = [],
): Promise<Datrix> {
	const factory = await createTestConfig(tmpDir, schemas, skipCreate, plugins);
	return await factory();
}

/**
 * Get temporary directory path for migration e2e tests
 *
 * @param name - Unique name for test isolation
 */
export function getTmpDir(name: string): string {
	return path.join(
		process.cwd(),
		"packages",
		"core",
		"tests",
		"migration",
		"e2e",
		".tmp",
		getRunId(),
		name,
	);
}
