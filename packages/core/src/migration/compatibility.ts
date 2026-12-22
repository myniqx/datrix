import type { DatabaseAdapter } from "../types/adapter";
import { MigrationSystemError } from "../types/core/migration";

export const REQUIRED_MIGRATION_LEVEL = 2;

/**
 * Refuse adapters that would apply a migration only partly.
 *
 * Peer dependency ranges do not prevent this: an older adapter accepts every
 * newer core of the same minor version.
 */
export function assertMigrationSupport(adapter: DatabaseAdapter): void {
	if ((adapter.migrationLevel ?? 1) >= REQUIRED_MIGRATION_LEVEL) return;
	throw new MigrationSystemError(
		`The installed "${adapter.name}" adapter is older than @datrix/core and does not apply index and foreign key changes completely. ` +
			`Update all @datrix/* packages to the same version (0.3.2 or newer).`,
		"MIGRATION_ERROR",
	);
}
