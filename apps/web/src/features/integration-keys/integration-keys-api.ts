import { createdIntegrationKeySchema, integrationKeyListSchema } from '@pos/shared';
import { z } from 'zod';
import { request } from '../../lib/api';

// The keys other systems (the ERP, the website) sign in with: only a group administrator sees
// and makes them, and the key itself comes back only once, when it is made.
export const listIntegrationKeys = () =>
  request('/integration-keys', { schema: integrationKeyListSchema });

export const createIntegrationKey = (name: string) =>
  request('/integration-keys', {
    method: 'POST',
    body: { name },
    schema: createdIntegrationKeySchema,
  });

export const revokeIntegrationKey = (id: string) =>
  request(`/integration-keys/${id}`, { method: 'DELETE', schema: z.undefined() });
