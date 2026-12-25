/**
 * Config Validator
 *
 * Validates DatrixConfig structure and values
 */

import { DatrixConfig, MigrationConfig } from "../types/core/config";
import { isDatabaseAdapter } from "../types/adapter";
import { isDatrixPlugin } from "../types/core/plugin";
import {
	throwConfigInvalidType,
	throwConfigArrayItem,
	throwConfigMultiple,
	throwConfigFieldType,
	throwConfigBooleanField,
} from "./error-helper";

const isObject = (obj: unknown): boolean =>
	typeof obj === "object" && obj !== null;

/**
 * Validate DatrixConfig structure
 */
export function validateConfig(config: unknown): DatrixConfig {
	const errors: string[] = [];

	// 1. Check if object
	if (typeof config !== "object" || config === null) {
		throwConfigInvalidType("root", "object", config);
	}

	// 2. Validate adapter (required)
	if (!("adapter" in config)) {
		errors.push('Config must have "adapter" property');
	} else if (!isDatabaseAdapter(config["adapter"])) {
		errors.push(
			"Config.adapter must be a valid DatabaseAdapter instance (PostgresAdapter, MySQLAdapter, etc.)",
		);
	}

	// 3. Validate schemas (required)
	if (!("schemas" in config)) {
		errors.push('Config must have "schemas" property');
	} else {
		try {
			validateSchemas(config["schemas"]);
		} catch (error) {
			errors.push(`Config.schemas: ${(error as Error).message}`);
		}
	}

	// 4. Validate plugins (optional)
	if ("plugins" in config && config["plugins"] !== undefined) {
		try {
			validatePlugins(config["plugins"]);
		} catch (error) {
			errors.push(`Config.plugins: ${(error as Error).message}`);
		}
	}

	// 5. Validate idType (optional)
	if ("idType" in config && config["idType"] !== undefined) {
		if (config["idType"] !== "int" && config["idType"] !== "uuid") {
			errors.push(
				`Config.idType must be "int" or "uuid", got ${JSON.stringify(config["idType"])}`,
			);
		}
	}

	// 6. Validate migration config (optional)
	if ("migration" in config && config["migration"] !== undefined) {
		try {
			validateMigrationConfig(config["migration"]);
		} catch (error) {
			errors.push(`Config.migration: ${(error as Error).message}`);
		}
	}

	// Return validation result
	if (errors.length > 0) {
		throwConfigMultiple(errors);
	}

	return config as DatrixConfig;
}

/**
 * Validate schemas array
 */
function validateSchemas(schemas: unknown): void {
	if (!Array.isArray(schemas)) {
		throwConfigFieldType("schemas", "array", schemas);
	}

	// An empty array is valid: plugin schemas or internal-only setups
	// (e.g. the _datrix meta table) work without user schemas

	for (let i = 0; i < schemas.length; i++) {
		const schema = schemas[i];

		if (!isObject(schema)) {
			throwConfigArrayItem("schemas", i, "must be an object", schema);
		}

		if (!("name" in schema) || typeof schema["name"] !== "string") {
			throwConfigArrayItem(
				"schemas",
				i,
				'must have a "name" property (string)',
				schema,
			);
		}

		if (!("fields" in schema) || !isObject(schema["fields"])) {
			throwConfigArrayItem(
				"schemas",
				i,
				`(${schema["name"]}) must have a "fields" property (object)`,
				schema,
			);
		}
	}
}

/**
 * Validate plugins array
 */
function validatePlugins(plugins: unknown): void {
	if (!Array.isArray(plugins)) {
		throwConfigFieldType("plugins", "array", plugins);
	}

	for (let i = 0; i < plugins.length; i++) {
		const plugin = plugins[i];

		if (!isDatrixPlugin(plugin)) {
			throwConfigArrayItem(
				"plugins",
				i,
				"must be a valid DatrixPlugin instance",
				plugin,
			);
		}
	}
}

/**
 * Validate migration config
 */
function validateMigrationConfig(migration: unknown): MigrationConfig {
	if (typeof migration !== "object" || migration === null) {
		throwConfigFieldType("migration", "object", migration);
	}

	// Validate auto
	if ("auto" in migration && typeof migration["auto"] !== "boolean") {
		throwConfigBooleanField("migration.auto", migration["auto"]);
	}

	return migration as unknown as MigrationConfig;
}
