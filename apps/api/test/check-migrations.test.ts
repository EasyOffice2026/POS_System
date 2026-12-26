import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, inject, it } from 'vitest';
import { readMigrationsFolder } from '../src/lib/migrations';

const apiFolder = fileURLToPath(new URL('..', import.meta.url));
const repoFolder = fileURLToPath(new URL('../../..', import.meta.url));

// Runs `npm run db:check` the way npm does, but without the repository's .env: DATABASE_URL is
// only the one given here.
function check(databaseUrl: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl };
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'prisma/check-migrations.ts'], {
    cwd: apiFolder,
    env,
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function withSchema(schema: string): string {
  const url = new URL(inject('databaseUrl'));
  url.searchParams.set('schema', schema);
  return url.toString();
}

describe('npm run db:check, before a release', () => {
  it('passes when the database has every migration', { timeout: 60_000 }, () => {
    const { status, output } = check(inject('databaseUrl'));
    expect(output).toContain(
      `Up to date: all ${readMigrationsFolder().length} migrations are applied`,
    );
    expect(status).toBe(0);
  });

  it('fails, and names them, when migrations are missing', { timeout: 60_000 }, () => {
    const { status, output } = check(withSchema('pos_test_no_such_schema'));
    expect(status).toBe(1);
    expect(output).toContain('Missing ');
    expect(output).toContain('  20261008223000_init');
    expect(output).toContain('  20261101090000_print_bridge');
    // The newest one too, whichever branch brought it.
    expect(output).toContain(`  ${readMigrationsFolder().at(-1)}`);
  });

  it(
    'fails apart when the database cannot be reached, without naming it',
    { timeout: 60_000 },
    () => {
      const { status, output } = check('postgresql://pos:secret-pw@127.0.0.1:1/pos?schema=pos');
      expect(status).toBe(2);
      expect(output).toContain('cannot be read (DatabaseNotReachable)');
      expect(output).not.toContain('127.0.0.1');
      expect(output).not.toContain('secret-pw');
    },
  );
});

describe('the bundle of a build', () => {
  it(
    'carries the names of its migrations, not the folder it runs next to',
    { timeout: 60_000 },
    () => {
      const folder = mkdtempSync(join(tmpdir(), 'pos-bundle-'));
      try {
        writeFileSync(
          join(folder, 'package.json'),
          JSON.stringify({ name: 'bundle-test', type: 'module' }),
        );
        for (const name of ['20250101000000_a', '20260101000000_b']) {
          mkdirSync(join(folder, 'prisma', 'migrations', name), { recursive: true });
          writeFileSync(join(folder, 'prisma', 'migrations', name, 'migration.sql'), 'SELECT 1;');
        }
        // An absolute path, with forward slashes also on Windows.
        const migrationsModule = join(apiFolder, 'src', 'lib', 'migrations.ts').replaceAll(
          '\\',
          '/',
        );
        writeFileSync(
          join(folder, 'entry.ts'),
          `import { bundledMigrations } from '${migrationsModule}';\n` +
            'console.log(JSON.stringify(bundledMigrations()));\n',
        );

        const bundle = spawnSync(
          process.execPath,
          [join(repoFolder, 'scripts', 'bundle-node.mjs'), 'entry.ts'],
          { cwd: folder, encoding: 'utf8' },
        );
        expect(bundle.status, bundle.stderr).toBe(0);
        // The folder goes, as it is not shipped with a bundle.
        rmSync(join(folder, 'prisma'), { recursive: true, force: true });

        const run = spawnSync(process.execPath, [join(folder, 'dist', 'entry.js')], {
          encoding: 'utf8',
        });
        expect(run.stderr).toBe('');
        expect(JSON.parse(run.stdout)).toEqual(['20250101000000_a', '20260101000000_b']);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );
});
