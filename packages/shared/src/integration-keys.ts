import { z } from 'zod';

// The keys other systems (the ERP, the website) sign in with, made by a group administrator.
// The key itself is shown once, when it is made; afterwards only its name and dates are known.
export const INTEGRATION_KEY_PREFIX = 'posk_';

export const createIntegrationKeyRequestSchema = z.strictObject({
  name: z.string().trim().min(1, 'KEY_NAME_REQUIRED').max(100, 'NAME_TOO_LONG'),
});
export type CreateIntegrationKeyRequest = z.infer<typeof createIntegrationKeyRequestSchema>;

export const integrationKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
});
export type IntegrationKey = z.infer<typeof integrationKeySchema>;

export const integrationKeyListSchema = z.array(integrationKeySchema);

export const createdIntegrationKeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  key: z.string().startsWith(INTEGRATION_KEY_PREFIX),
});
export type CreatedIntegrationKey = z.infer<typeof createdIntegrationKeySchema>;
