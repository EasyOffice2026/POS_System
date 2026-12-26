// Bundles a Node service into dist/ with esbuild. Run it from the service's folder:
//   node ../../scripts/bundle-node.mjs src/server.ts
//
// Packages in "dependencies" stay external because they are installed in production.
// Workspace packages (@pos/*) are listed in "devDependencies", so they are bundled in.
//
// A service with a prisma/migrations folder (the API) gets the names of its migrations written
// into the bundle, for the readiness check (apps/api/src/lib/migrations.ts): the folder itself is
// not shipped.
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';

const entry = process.argv[2];
if (!entry) {
  console.error('Usage: bundle-node.mjs <entry file>');
  process.exit(1);
}

const pkg = JSON.parse(await readFile('package.json', 'utf8'));

const define = {};
const migrationsFolder = 'prisma/migrations';
if (existsSync(migrationsFolder)) {
  const entries = await readdir(migrationsFolder, { withFileTypes: true });
  const names = entries
    .filter((e) => e.isDirectory() && existsSync(join(migrationsFolder, e.name, 'migration.sql')))
    .map((e) => e.name)
    .sort();
  define.__POS_BUNDLED_MIGRATIONS__ = JSON.stringify(names);
  console.log(`Bundling the names of ${names.length} migrations.`);
}

await build({
  entryPoints: [entry],
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  external: Object.keys(pkg.dependencies ?? {}),
  define,
  // A CommonJS package that is bundled in (the print bridge's pngjs) still calls require() for
  // Node's own modules; an ES module has none unless it makes one.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: 'info',
});
