import { describe, expect, it } from 'vitest';
import {
  createdIntegrationKeySchema,
  createIntegrationKeyRequestSchema,
  integrationKeySchema,
} from './integration-keys';

describe('integration keys', () => {
  it('need a name, trimmed, of at most 100 characters', () => {
    expect(createIntegrationKeyRequestSchema.parse({ name: '  Website  ' })).toEqual({
      name: 'Website',
    });
    expect(createIntegrationKeyRequestSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(createIntegrationKeyRequestSchema.safeParse({ name: 'x'.repeat(101) }).success).toBe(
      false,
    );
    expect(createIntegrationKeyRequestSchema.safeParse({ name: 'x', key: 'y' }).success).toBe(
      false,
    );
  });

  it('are listed without the key itself', () => {
    const listed = integrationKeySchema.parse({
      id: '0198a1b2-0000-7000-8000-000000000001',
      name: 'Website',
      createdAt: '2026-12-23T10:00:00.000Z',
      lastUsedAt: null,
      revokedAt: null,
      key: 'posk_secret',
    });
    expect(listed).not.toHaveProperty('key');
  });

  it('show the key once, with its prefix', () => {
    const made = { id: '0198a1b2-0000-7000-8000-000000000001', name: 'Website' };
    expect(createdIntegrationKeySchema.safeParse({ ...made, key: 'posk_abc' }).success).toBe(true);
    expect(createdIntegrationKeySchema.safeParse({ ...made, key: 'pb_abc' }).success).toBe(false);
  });
});
