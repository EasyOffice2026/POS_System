import type { IntegrationKey } from '@pos/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from 'i18next';
import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../../i18n/format';
import { fullBrandManager, groupAdmin, sessionFor } from '../../test/fixtures';
import { errorResponse, json, type MockHandler, mockApi } from '../../test/mock-api';
import { renderApp } from '../../test/render-app';

const REFRESH = 'POST /api/v1/auth/refresh';
const LIST = 'GET /api/v1/integration-keys';
const MAKE = 'POST /api/v1/integration-keys';

const website: IntegrationKey = {
  id: '01990000-0000-7000-8000-000000000901',
  name: 'Website',
  createdAt: '2026-12-01T08:00:00.000Z',
  lastUsedAt: '2026-12-22T19:30:00.000Z',
  revokedAt: null,
};
const erp: IntegrationKey = {
  id: '01990000-0000-7000-8000-000000000902',
  name: 'ERP',
  createdAt: '2026-11-12T08:00:00.000Z',
  lastUsedAt: null,
  revokedAt: null,
};
const old: IntegrationKey = {
  id: '01990000-0000-7000-8000-000000000903',
  name: 'Old website',
  createdAt: '2026-10-01T08:00:00.000Z',
  lastUsedAt: '2026-11-30T10:00:00.000Z',
  revokedAt: '2026-12-01T09:00:00.000Z',
};

function openKeys(
  keys: IntegrationKey[] = [website, erp, old],
  extra: Record<string, MockHandler> = {},
) {
  const api = mockApi({
    [REFRESH]: () => json(sessionFor(groupAdmin)),
    [LIST]: () => json(keys),
    ...extra,
  });
  renderApp('/admin/integration-keys');
  return api;
}

const rowOf = async (name: string) =>
  (await screen.findByRole('rowheader', { name })).closest('tr') as HTMLElement;
const when = (iso: string) => formatDateTime(iso, 'en');

describe('the integration keys page', () => {
  it('lists each key with when it was made, last used and revoked, never the key', async () => {
    openKeys();

    const row = within(await rowOf('Website'));
    expect(row.getByText(when(website.createdAt))).toBeVisible();
    expect(row.getByText(when(website.lastUsedAt ?? ''))).toBeVisible();
    expect(row.getByText('Active')).toBeVisible();
    expect(row.getByRole('button', { name: 'Revoke the key Website' })).toBeVisible();

    expect(within(await rowOf('ERP')).getByText('Never')).toBeVisible();

    const revoked = within(await rowOf('Old website'));
    expect(revoked.getByText(`Revoked on ${when(old.revokedAt ?? '')}`)).toBeVisible();
    expect(revoked.queryByRole('button')).toBeNull();
    expect(document.body.textContent).not.toContain('posk_');
  });

  it('makes a key, shows it once, and lists it without the key after', async () => {
    const user = userEvent.setup();
    const made = { id: '01990000-0000-7000-8000-000000000904', name: 'Website 2', key: 'posk_abc' };
    let keys = [website];
    const api = mockApi({
      [REFRESH]: () => json(sessionFor(groupAdmin)),
      [LIST]: () => json(keys),
      [MAKE]: () => {
        keys = [{ ...website, id: made.id, name: made.name, lastUsedAt: null }, website];
        return json(made, 201);
      },
    });
    renderApp('/admin/integration-keys');

    await user.type(await screen.findByLabelText('Name'), '  Website 2 ');
    await user.click(screen.getByRole('button', { name: 'Make a key' }));

    expect(await screen.findByLabelText('Key for Website 2')).toHaveValue('posk_abc');
    expect(screen.getByText(/it is shown only once/)).toBeVisible();
    expect(api.calls.find((call) => call.key === MAKE)?.body).toEqual({ name: 'Website 2' });
    expect(await rowOf('Website 2')).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveValue('');

    await user.click(screen.getByRole('button', { name: 'Done, hide the key' }));
    expect(screen.queryByLabelText('Key for Website 2')).toBeNull();
    expect(document.body.textContent).not.toContain('posk_abc');
  });

  it('asks for a name before it sends anything', async () => {
    const user = userEvent.setup();
    const api = openKeys([]);
    expect(await screen.findByText('No keys yet.')).toBeVisible();

    await user.type(screen.getByLabelText('Name'), '   ');
    await user.click(screen.getByRole('button', { name: 'Make a key' }));

    expect(await screen.findByText('Enter a name for the key.')).toBeVisible();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(api.count(MAKE)).toBe(0);
  });

  it('shows the server refusing a key', async () => {
    const user = userEvent.setup();
    openKeys([], { [MAKE]: () => errorResponse(403, 'FORBIDDEN') });

    await user.type(await screen.findByLabelText('Name'), 'Website');
    await user.click(screen.getByRole('button', { name: 'Make a key' }));

    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByLabelText(/^Key for/)).toBeNull();
  });

  it('revokes a key after asking, and shows it revoked', async () => {
    const user = userEvent.setup();
    let keys = [website];
    const revokedAt = '2026-12-23T09:00:00.000Z';
    const api = mockApi({
      [REFRESH]: () => json(sessionFor(groupAdmin)),
      [LIST]: () => json(keys),
      [`DELETE /api/v1/integration-keys/${website.id}`]: () => {
        keys = [{ ...website, revokedAt }];
        return new Response(null, { status: 204 });
      },
    });
    renderApp('/admin/integration-keys');

    await user.click(await screen.findByRole('button', { name: 'Revoke the key Website' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke the key Website?' });
    expect(within(dialog).getByText(/can no longer reach the POS/)).toBeVisible();

    // Cancel changes nothing.
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.count(`DELETE /api/v1/integration-keys/${website.id}`)).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Revoke the key Website' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }),
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(`Revoked on ${when(revokedAt)}`)).toBeVisible();
    expect(api.count(`DELETE /api/v1/integration-keys/${website.id}`)).toBe(1);
  });

  it('is only for the group administrator', async () => {
    mockApi({ [REFRESH]: () => json(sessionFor(fullBrandManager)) });
    renderApp('/admin/integration-keys');

    expect(await screen.findByText('You do not have permission to open this page.')).toBeVisible();
  });

  it('is in Arabic for an Arabic reader', async () => {
    await i18n.changeLanguage('ar');
    mockApi({
      [REFRESH]: () => json(sessionFor(groupAdmin)),
      [LIST]: () => json([erp]),
    });
    renderApp('/admin/integration-keys');

    expect(await screen.findByRole('heading', { level: 1, name: 'مفاتيح الربط' })).toBeVisible();
    expect(await screen.findByText('لم يُستخدم')).toBeVisible();
  });
});
