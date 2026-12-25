import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  brandManager,
  burgerBrand,
  groupAdmin,
  page,
  pizzaBrand,
  pizzaMall,
  sessionFor,
} from '../../test/fixtures';
import { errorResponse, json, mockApi, type MockHandler } from '../../test/mock-api';
import { renderApp } from '../../test/render-app';
import { sessionStore } from '../../lib/session-store';

// Single sign-on from the ERP (docs/specs/029-erp-link.md): the page shows whose account the
// link opens, and signs in only when the person confirms it.
const REFRESH = 'POST /api/v1/auth/refresh';
const CHECK = 'POST /api/v1/auth/sso/check';
const SSO = 'POST /api/v1/auth/sso';
const LOGOUT = 'POST /api/v1/auth/logout';

const dashboard: Record<string, MockHandler> = {
  'GET /api/v1/inventory/alerts': () => json({ data: [] }),
  'GET /api/v1/brands': () => json(page([pizzaBrand, burgerBrand])),
  [`GET /api/v1/brands/${pizzaBrand.id}/branches`]: () => json(page([pizzaMall])),
  [`GET /api/v1/brands/${burgerBrand.id}/branches`]: () => json(page([])),
};
const noSession: MockHandler = () => errorResponse(401, 'INVALID_REFRESH_TOKEN');
const adminAccount = () => json({ name: groupAdmin.name, email: 'admin@pos.local' });

beforeEach(() => {
  sessionStore.set(null);
  window.history.replaceState(null, '', '/sso#ticket=ticket-1');
});

describe('the sign-in link from the ERP', () => {
  it('shows whose account it opens, and signs in only after Continue', async () => {
    const api = mockApi({
      [REFRESH]: noSession,
      [CHECK]: adminAccount,
      [SSO]: () => json(sessionFor(groupAdmin)),
      ...dashboard,
    });
    const user = userEvent.setup();
    const { router } = renderApp('/sso');

    expect(await screen.findByRole('heading', { name: 'Sign in to the POS' })).toBeInTheDocument();
    expect(screen.getByText(groupAdmin.name)).toBeInTheDocument();
    expect(screen.getByText('admin@pos.local')).toBeInTheDocument();
    expect(api.calls.find((call) => call.key === CHECK)?.body).toEqual({ ticket: 'ticket-1' });
    expect(api.count(SSO)).toBe(0);
    // The ticket leaves the address bar at once.
    expect(window.location.hash).toBe('');

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('Welcome, Group Admin')).toBeInTheDocument();
    expect(api.calls.find((call) => call.key === SSO)?.body).toEqual({ ticket: 'ticket-1' });
    expect(router.state.location.pathname).toBe('/admin');
  });

  it('does not sign in when the person cancels', async () => {
    const api = mockApi({ [REFRESH]: noSession, [CHECK]: adminAccount });
    const user = userEvent.setup();
    const { router } = renderApp('/sso');

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(api.count(SSO)).toBe(0);
  });

  it('warns that it replaces the account signed in here, and signs that one out first', async () => {
    const api = mockApi({
      [REFRESH]: () => json(sessionFor(brandManager)),
      [CHECK]: adminAccount,
      [LOGOUT]: () => new Response(null, { status: 204 }),
      [SSO]: () => json(sessionFor(groupAdmin)),
      ...dashboard,
    });
    const user = userEvent.setup();
    renderApp('/sso');

    expect(
      await screen.findByText(
        `You are signed in here as ${brandManager.name}. Continuing signs that account out.`,
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('Welcome, Group Admin')).toBeInTheDocument();
    const order = api.calls.map((call) => call.key).filter((key) => key === LOGOUT || key === SSO);
    expect(order).toEqual([LOGOUT, SSO]);
  });

  it('keeps the account signed in here when the person cancels', async () => {
    const api = mockApi({
      [REFRESH]: () => json(sessionFor(groupAdmin)),
      [CHECK]: () => json({ name: brandManager.name, email: 'pizza.manager@pos.local' }),
      ...dashboard,
    });
    const user = userEvent.setup();
    const { router } = renderApp('/sso');

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Welcome, Group Admin')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin');
    expect(api.count(SSO)).toBe(0);
    expect(api.count(LOGOUT)).toBe(0);
  });

  it('goes straight in when the same person is already signed in', async () => {
    const api = mockApi({
      [REFRESH]: () => json(sessionFor(groupAdmin)),
      [CHECK]: () => json({ name: groupAdmin.name, email: 'ADMIN@pos.local' }),
      ...dashboard,
    });
    renderApp('/sso');

    expect(await screen.findByText('Welcome, Group Admin')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    expect(api.count(SSO)).toBe(0);
  });

  it('says so when the link is not good', async () => {
    const api = mockApi({
      [REFRESH]: noSession,
      [CHECK]: () => errorResponse(401, 'INVALID_CREDENTIALS'),
    });
    renderApp('/sso');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This sign-in link is not valid or has expired.',
    );
    expect(screen.getByRole('link', { name: 'Go to sign-in' })).toBeInTheDocument();
    expect(api.count(SSO)).toBe(0);
  });

  it('says so when the link has no ticket', async () => {
    window.history.replaceState(null, '', '/sso');
    const api = mockApi({ [REFRESH]: noSession });
    renderApp('/sso');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This sign-in link is not valid or has expired.',
    );
    await waitFor(() => expect(api.count(CHECK)).toBe(0));
  });
});
