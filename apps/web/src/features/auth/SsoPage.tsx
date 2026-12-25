import {
  type AuthUser,
  sessionResponseSchema,
  type SsoCheckResponse,
  ssoCheckResponseSchema,
} from '@pos/shared';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { primaryButtonClass, secondaryButtonClass } from '../../components/form';
import { refreshSession, request } from '../../lib/api';
import { sessionStore } from '../../lib/session-store';
import { useAuth } from './auth-context';

type Step =
  | { kind: 'checking' }
  | { kind: 'confirm'; account: SsoCheckResponse; current: AuthUser | null }
  | { kind: 'signingIn' }
  | { kind: 'failed' };

const sameEmail = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

// Single sign-on from the ERP (docs/specs/029-erp-link.md): the ERP opens /sso#ticket=…, with the
// ticket in the fragment so it stays out of the server logs. The page first asks whose account
// the ticket opens and has the person confirm it: a link someone else sends cannot sign a person
// into another account, or replace the account they are signed in with, without them seeing it.
export function SsoPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [ticket] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('ticket'));
  const [step, setStep] = useState<Step>(() =>
    ticket ? { kind: 'checking' } : { kind: 'failed' },
  );
  const started = useRef(false);

  useEffect(() => {
    if (started.current || !ticket) return;
    started.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    // A session restored from an older cookie must finish first, so the page knows who is
    // signed in here already.
    refreshSession()
      .catch(() => null)
      .then(async () => {
        const current = sessionStore.get()?.user ?? null;
        const account = await request('/auth/sso/check', {
          method: 'POST',
          body: { ticket },
          schema: ssoCheckResponseSchema,
          authenticated: false,
        });
        if (current && sameEmail(current.email, account.email)) {
          // Already signed in as this person: nothing to change.
          void navigate('/', { replace: true });
          return;
        }
        setStep({ kind: 'confirm', account, current });
      })
      .catch(() => setStep({ kind: 'failed' }));
  }, [navigate, ticket]);

  async function signIn(current: AuthUser | null) {
    if (!ticket) return;
    setStep({ kind: 'signingIn' });
    try {
      // Sign the other account out properly, and drop its data from the page.
      if (current) await logout();
      const session = await request('/auth/sso', {
        method: 'POST',
        body: { ticket },
        schema: sessionResponseSchema,
        authenticated: false,
      });
      sessionStore.set(session);
      void navigate('/', { replace: true });
    } catch {
      setStep({ kind: 'failed' });
    }
  }

  function cancel(current: AuthUser | null) {
    void navigate(current ? '/' : '/login', { replace: true });
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow">
        {step.kind === 'failed' && (
          <div className="space-y-4 text-center">
            <p role="alert">{t('sso.failed')}</p>
            <Link className="underline" to="/login">
              {t('sso.toLogin')}
            </Link>
          </div>
        )}
        {step.kind === 'checking' && <p className="text-center">{t('sso.checking')}</p>}
        {step.kind === 'signingIn' && <p className="text-center">{t('sso.signingIn')}</p>}
        {step.kind === 'confirm' && (
          <div className="space-y-4">
            <div>
              <p className="text-sm text-slate-500">{t('app.name')}</p>
              <h1 className="text-xl font-semibold text-slate-900">{t('sso.confirmTitle')}</h1>
            </div>
            <p>{t('sso.confirmAs')}</p>
            <p className="rounded-md bg-slate-50 p-3">
              <span className="block font-semibold text-slate-900">{step.account.name}</span>
              <span className="block break-all text-sm text-slate-600" dir="ltr">
                {step.account.email}
              </span>
            </p>
            {step.current && (
              <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
                {t('sso.replaces', { name: step.current.name })}
              </p>
            )}
            <p className="text-sm text-slate-600">{t('sso.notYou')}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => cancel(step.current)}
              >
                {t('sso.cancel')}
              </button>
              <button
                type="button"
                className={primaryButtonClass}
                onClick={() => void signIn(step.current)}
              >
                {t('sso.continue')}
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
