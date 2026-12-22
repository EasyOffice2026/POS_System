import { apiError, type HealthResponse } from '@pos/shared';
import { Router } from 'express';
import { bundledMigrations, missingMigrations } from '../../lib/migrations';
import type { PrismaClient } from '../../lib/prisma';

// Two checks for the host (docs/deployment.md):
// - GET /health: the API process is up. Use it to restart a stuck container.
// - GET /health/ready: the API can also reach its database, and the database has every migration
//   this build was made with. Use it to send traffic, and to check a release.
export function createHealthRouter({
  prisma,
  schema,
  migrations = bundledMigrations(),
}: {
  prisma: PrismaClient;
  // The Postgres schema of DATABASE_URL (?schema=pos), where Prisma keeps _prisma_migrations.
  schema: string | undefined;
  // Tests pass their own list; otherwise the migrations of this build.
  migrations?: readonly string[];
}): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const body: HealthResponse = { status: 'ok', service: 'api' };
    res.json(body);
  });

  router.get('/ready', async (_req, res) => {
    let missing: string[];
    try {
      missing = await missingMigrations(prisma, schema, migrations);
    } catch {
      res.status(503).json(apiError('DATABASE_UNAVAILABLE', 'The database cannot be reached'));
      return;
    }
    if (missing.length > 0) {
      res
        .status(503)
        .json(
          apiError(
            'MIGRATIONS_PENDING',
            `The database is missing ${missing.length} migration(s) of this release`,
            { missing },
          ),
        );
      return;
    }
    const body: HealthResponse = { status: 'ok', service: 'api' };
    res.json(body);
  });

  return router;
}
