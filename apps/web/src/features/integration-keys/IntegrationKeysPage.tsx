import {
  type CreatedIntegrationKey,
  createIntegrationKeyRequestSchema,
  type IntegrationKey,
} from '@pos/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../../components/Dialog';
import {
  dangerButtonClass,
  fieldAttributes,
  fieldClass,
  FormField,
  primaryButtonClass,
  secondaryButtonClass,
} from '../../components/form';
import { formatDateTime } from '../../i18n/format';
import { fieldsFromIssues, messageFor, problemsFrom } from '../../lib/error-messages';
import {
  createIntegrationKey,
  listIntegrationKeys,
  revokeIntegrationKey,
} from './integration-keys-api';

const KEYS = ['integration-keys'];

// The keys the ERP and the website sign in with (docs/website-orders.md, docs/specs/029-erp-link.md).
// A group administrator makes one for each system, copies it once, and revokes it when the
// system should no longer reach the POS. The POS keeps only a fingerprint of each key.
export function IntegrationKeysPage() {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const nameId = useId();
  const [name, setName] = useState('');
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<CreatedIntegrationKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<IntegrationKey | null>(null);
  const [revokeProblem, setRevokeProblem] = useState<string | null>(null);

  const keys = useQuery({ queryKey: KEYS, queryFn: listIntegrationKeys });

  const create = useMutation({
    mutationFn: createIntegrationKey,
    onSuccess: async (key) => {
      setMade(key);
      setCopied(false);
      setName('');
      await queryClient.invalidateQueries({ queryKey: KEYS });
    },
    onError: (error) => {
      const problems = problemsFrom(error);
      setNameProblem(problems.fields.name ?? null);
      setProblem(problems.form);
    },
  });

  const revoke = useMutation({
    mutationFn: revokeIntegrationKey,
    onSuccess: async () => {
      setRevoking(null);
      await queryClient.invalidateQueries({ queryKey: KEYS });
    },
    onError: (error) => setRevokeProblem(problemsFrom(error).form),
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    const parsed = createIntegrationKeyRequestSchema.safeParse({ name });
    if (!parsed.success) {
      setNameProblem(fieldsFromIssues(parsed.error.issues).name ?? 'invalid');
      return;
    }
    setNameProblem(null);
    create.mutate(parsed.data.name);
  }

  const when = (iso: string) => formatDateTime(iso, i18n.language);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t('integrationKeys.title')}</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">{t('integrationKeys.intro')}</p>
      </div>

      <form
        onSubmit={submit}
        noValidate
        aria-labelledby={`${nameId}-title`}
        className="max-w-3xl space-y-3 rounded-lg border border-slate-200 bg-white p-4"
      >
        <h2 id={`${nameId}-title`} className="font-semibold">
          {t('integrationKeys.new')}
        </h2>
        <p className="text-sm text-slate-600">{t('integrationKeys.nameHint')}</p>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <FormField
              id={nameId}
              label={t('integrationKeys.name')}
              error={nameProblem ? messageFor(nameProblem, t) : undefined}
            >
              <input
                {...fieldAttributes(nameId, { error: nameProblem !== null })}
                type="text"
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                className={fieldClass}
              />
            </FormField>
          </div>
          <button
            type="submit"
            disabled={create.isPending}
            className={`${primaryButtonClass} mt-6`}
          >
            {create.isPending ? t('integrationKeys.creating') : t('integrationKeys.create')}
          </button>
        </div>
        {problem && (
          <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-700">
            {messageFor(problem, t)}
          </p>
        )}

        {made && (
          <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3">
            <label htmlFor={`${nameId}-key`} className="block text-sm font-semibold text-slate-900">
              {t('integrationKeys.keyOf', { name: made.name })}
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id={`${nameId}-key`}
                type="text"
                readOnly
                dir="ltr"
                value={made.key}
                onFocus={(event) => event.target.select()}
                className={`${fieldClass} min-w-0 flex-1 font-mono text-xs`}
              />
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(made.key).then(() => setCopied(true));
                }}
                className={secondaryButtonClass}
              >
                {t('common.copy')}
              </button>
            </div>
            <p role="status" className="text-sm text-amber-900">
              {copied ? t('integrationKeys.copied') : t('integrationKeys.shownOnce')}
            </p>
            <button type="button" onClick={() => setMade(null)} className={secondaryButtonClass}>
              {t('integrationKeys.hide')}
            </button>
          </div>
        )}
      </form>

      <section aria-labelledby={`${nameId}-list`} className="space-y-3">
        <h2 id={`${nameId}-list`} className="font-semibold">
          {t('integrationKeys.list')}
        </h2>
        {keys.isPending && <p className="text-sm text-slate-500">{t('common.loading')}</p>}
        {keys.isError && (
          <p role="alert" className="text-sm text-red-700">
            {t('common.loadError')}
          </p>
        )}
        {keys.data?.length === 0 && (
          <p className="text-sm text-slate-600">{t('integrationKeys.none')}</p>
        )}
        {keys.data && keys.data.length > 0 && (
          <div className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="w-full text-start text-sm">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('integrationKeys.name')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('integrationKeys.created')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('integrationKeys.lastUsed')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    {t('integrationKeys.status')}
                  </th>
                  <th scope="col" className="px-3 py-2 text-start font-medium">
                    <span className="sr-only">{t('integrationKeys.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {keys.data.map((key) => (
                  <tr key={key.id} className={key.revokedAt ? 'text-slate-500' : undefined}>
                    <th scope="row" className="px-3 py-2 text-start font-medium">
                      {key.name}
                    </th>
                    <td className="px-3 py-2">{when(key.createdAt)}</td>
                    <td className="px-3 py-2">
                      {key.lastUsedAt ? when(key.lastUsedAt) : t('integrationKeys.neverUsed')}
                    </td>
                    <td className="px-3 py-2">
                      {key.revokedAt
                        ? t('integrationKeys.revokedOn', { date: when(key.revokedAt) })
                        : t('common.statusActive')}
                    </td>
                    <td className="px-3 py-2 text-end">
                      {!key.revokedAt && (
                        <button
                          type="button"
                          onClick={() => {
                            setRevokeProblem(null);
                            setRevoking(key);
                          }}
                          aria-label={t('integrationKeys.revokeNamed', { name: key.name })}
                          className={dangerButtonClass}
                        >
                          {t('integrationKeys.revoke')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {revoking && (
        <Dialog
          title={t('integrationKeys.revokeTitle', { name: revoking.name })}
          onClose={() => setRevoking(null)}
          footer={
            <>
              <button
                type="button"
                onClick={() => setRevoking(null)}
                className={secondaryButtonClass}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(revoking.id)}
                className={dangerButtonClass}
              >
                {revoke.isPending ? t('integrationKeys.revoking') : t('integrationKeys.revoke')}
              </button>
            </>
          }
        >
          <p className="text-sm text-slate-700">{t('integrationKeys.revokeWarning')}</p>
          {revokeProblem && (
            <p role="alert" className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-700">
              {messageFor(revokeProblem, t)}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
