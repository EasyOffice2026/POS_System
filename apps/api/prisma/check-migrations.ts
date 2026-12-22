// Before a release: does the database in DATABASE_URL have every migration of this checkout?
// Read-only; it changes nothing (docs/deployment.md, "Before a release").
//
//   npm run db:check
//
// Exit code 0: up to date. 1: migrations are missing (their names are printed); apply them first.
// 2: the database could not be read. The address is never printed.
import { missingMigrations, readMigrationsFolder } from '../src/lib/migrations';
import { createPrismaClient, poolOptions } from '../src/lib/prisma';

// Same default as src/config.ts and prisma.config.ts: the credentials of docker-compose.yml.
const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://pos:pos@localhost:5432/pos';

let schema: string | undefined;
try {
  schema = poolOptions(databaseUrl).schema;
} catch (error) {
  console.error(`DATABASE_URL cannot be read: ${(error as Error).message}`);
  process.exit(2);
}

const expected = readMigrationsFolder();
const prisma = createPrismaClient(databaseUrl);
let missing: string[];
try {
  missing = await missingMigrations(prisma, schema, expected);
} catch (error) {
  // Only the error's code: the message of a failed connection names the host.
  console.error(`The database of DATABASE_URL cannot be read (${errorCode(error)}).`);
  await prisma.$disconnect().catch(() => {});
  process.exit(2);
}
await prisma.$disconnect();

const where = `the database of DATABASE_URL, schema "${schema ?? 'public'}"`;
if (missing.length === 0) {
  console.log(`Up to date: all ${expected.length} migrations are applied in ${where}.`);
  process.exit(0);
}
console.error(
  `Missing ${missing.length} of ${expected.length} migrations in ${where}:\n` +
    missing.map((name) => `  ${name}`).join('\n') +
    '\nApply them (docs/deployment.md, "Before a release") before this code goes live.',
);
process.exit(1);

// What went wrong, in a word, such as DatabaseNotReachable or AuthenticationFailed: the driver's
// reason, which Prisma keeps under meta.driverAdapterError.cause.
function errorCode(error: unknown): string {
  const cause = (
    error as { meta?: { driverAdapterError?: { cause?: { kind?: unknown; code?: unknown } } } }
  )?.meta?.driverAdapterError?.cause;
  if (typeof cause?.kind === 'string') {
    return typeof cause.code === 'string' ? `${cause.kind} ${cause.code}` : cause.kind;
  }
  return error instanceof Error ? error.name : 'unknown error';
}
