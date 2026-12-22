import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestPrisma } from '../../test/helpers';
import { TEST_SCHEMA } from '../../test/test-database';
import { bundledMigrations, missingMigrations, readMigrationsFolder } from './migrations';

const prisma = createTestPrisma();
// A schema of its own, to hold a _prisma_migrations table with made-up rows.
const GUARD_SCHEMA = 'pos_test_migration_guard';

beforeAll(async () => {
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${GUARD_SCHEMA}" CASCADE`);
});
afterAll(async () => {
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${GUARD_SCHEMA}" CASCADE`);
  await prisma.$disconnect();
});

describe('the migrations of this build', () => {
  it('are the folders of prisma/migrations, in the order they are applied', () => {
    const names = readMigrationsFolder();
    expect(names[0]).toBe('20261008223000_init');
    expect(names).toContain('20261101090000_print_bridge');
    expect(names).not.toContain('migration_lock.toml');
    expect(names).toEqual([...names].sort());
    // Run from the source, not a bundle, the folder is read.
    expect(bundledMigrations()).toEqual(names);
  });

  it('leave out a folder without a migration.sql', () => {
    const folder = mkdtempSync(join(tmpdir(), 'pos-migrations-'));
    try {
      mkdirSync(join(folder, '20260101000000_b'));
      writeFileSync(join(folder, '20260101000000_b', 'migration.sql'), 'SELECT 1;');
      mkdirSync(join(folder, '20250101000000_a'));
      writeFileSync(join(folder, '20250101000000_a', 'migration.sql'), 'SELECT 1;');
      mkdirSync(join(folder, 'notes'));
      writeFileSync(join(folder, 'migration_lock.toml'), 'provider = "postgresql"');
      expect(readMigrationsFolder(folder)).toEqual(['20250101000000_a', '20260101000000_b']);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('the migrations a database is missing', () => {
  it('are none in the test database, which had them all applied', async () => {
    expect(await missingMigrations(prisma, TEST_SCHEMA, readMigrationsFolder())).toEqual([]);
  });

  it('are the ones of the build it has not had', async () => {
    const expected = [...readMigrationsFolder(), '20991231000000_not_yet'];
    expect(await missingMigrations(prisma, TEST_SCHEMA, expected)).toEqual([
      '20991231000000_not_yet',
    ]);
  });

  it('are all of them when the database never had a migration', async () => {
    expect(await missingMigrations(prisma, GUARD_SCHEMA, ['a', 'b'])).toEqual(['a', 'b']);
  });

  it('count a failed or rolled back migration as missing, and ignore ones the build does not have', async () => {
    await prisma.$executeRawUnsafe(`CREATE SCHEMA "${GUARD_SCHEMA}"`);
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "${GUARD_SCHEMA}"._prisma_migrations (
         migration_name VARCHAR(255) NOT NULL,
         finished_at TIMESTAMPTZ,
         rolled_back_at TIMESTAMPTZ
       )`,
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "${GUARD_SCHEMA}"._prisma_migrations VALUES
         ('1_applied', now(), NULL),
         ('2_failed', NULL, NULL),
         ('3_rolled_back', now(), now()),
         ('9_newer_release', now(), NULL)`,
    );

    expect(
      await missingMigrations(prisma, GUARD_SCHEMA, [
        '1_applied',
        '2_failed',
        '3_rolled_back',
        '4_never_run',
      ]),
    ).toEqual(['2_failed', '3_rolled_back', '4_never_run']);
  });
});
