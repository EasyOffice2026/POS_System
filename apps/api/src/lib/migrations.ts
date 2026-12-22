import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from './prisma';

// The migrations a build was made with, and the ones a database has not had yet. A release whose
// migrations were not applied fails at its first query of a new column, so the readiness check
// (GET /health/ready) and the check before a release (npm run db:check) both ask this first
// (docs/deployment.md, "Before a release").

// The bundle (scripts/bundle-node.mjs) writes the names in at build time, because the migrations
// folder is not shipped with it. Run from the source (tests, npm run dev, the scripts), it is not
// defined and the folder is read instead.
declare const __POS_BUNDLED_MIGRATIONS__: readonly string[] | undefined;

export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../prisma/migrations', import.meta.url));

// The folders that hold a migration.sql, in the order Prisma applies them (by name).
export function readMigrationsFolder(folder: string = MIGRATIONS_FOLDER): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter((entry) => {
      try {
        return readdirSync(join(folder, entry.name)).includes('migration.sql');
      } catch {
        return false;
      }
    })
    .map((entry) => entry.name)
    .sort();
}

export function bundledMigrations(): string[] {
  if (typeof __POS_BUNDLED_MIGRATIONS__ !== 'undefined') {
    return [...__POS_BUNDLED_MIGRATIONS__];
  }
  return readMigrationsFolder();
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

// The migrations of `expected` that the database has not finished. Read-only: one look at
// Prisma's own table, _prisma_migrations, in the schema of DATABASE_URL ("public" when it names
// none). A migration that failed, or was marked rolled back, counts as not applied, as it does for
// `prisma migrate status`. Migrations the database has and the build does not (a newer release was
// rolled back) are fine: migrations only add.
export async function missingMigrations(
  prisma: PrismaClient,
  schema: string | undefined,
  expected: readonly string[],
): Promise<string[]> {
  const table = `${quoteIdentifier(schema ?? 'public')}._prisma_migrations`;
  const [found] = await prisma.$queryRawUnsafe<{ exists: boolean }[]>(
    'SELECT to_regclass($1) IS NOT NULL AS "exists"',
    table,
  );
  if (!found?.exists) {
    return [...expected];
  }
  const rows = await prisma.$queryRawUnsafe<{ migration_name: string }[]>(
    `SELECT migration_name FROM ${table} WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`,
  );
  const applied = new Set(rows.map((row) => row.migration_name));
  return expected.filter((name) => !applied.has(name));
}
