import { useEffect, useMemo, useState } from 'react';
import { Header, Screen } from '@/components/layout';
import { Button, Card, FormField, Input, PageSkeleton, SectionHeader } from '@/components/ui';
import { useI18n, useT } from '@/lib/i18n';
import { translateError } from '@/lib/errors';
import { logEvent } from '@/lib/observability/log';
import {
  fetchIdentityConsentEvidence,
  fetchIdentityVerificationLog,
  fetchIdentityVerificationMonthlyReport,
  findInvoiceIdByNumber,
  useSupabaseAuth,
} from '@/lib/supabase';
import {
  monthToDate,
  toCsv,
  type ConsentEvidenceRow,
  type MonthlyReportRow,
  type VerificationLogRow,
} from '@/lib/identityVerification';

// =====================================================================
// /admin/identity-verifications — 20260502132400.
//
//   1. The monthly counter (identity_verification_monthly_report): per
//      mode, every attempt and what it ended in. "Verified at Nafath"
//      counts every attempt in which the provider returned an identity
//      — the number to compare with the provider's invoice — whatever
//      the rules of acceptance then decided.
//   2. The log of the month (identity_verification_log), with a CSV.
//   3. The evidence of consent (identity_consent_evidence): for a
//      customer or an offer — who, which offer, when, which version of
//      the text, the exact text shown, and what the attempt ended in.
//      Printable, with a CSV.
//
// Administrators only (the functions refuse anyone else, P0211). The
// page shows no identity number: the log and the evidence do not
// carry one.
// =====================================================================

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The current month in Riyadh, as a month input's value. */
function currentRiyadhMonth(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  return `${y}-${m}`;
}

function downloadCsv(fileName: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const REPORT_COLUMNS: { key: keyof MonthlyReportRow; label: string }[] = [
  { key: 'attempts', label: 'adminIdentity.report.attempts' },
  { key: 'provider_verified', label: 'adminIdentity.report.providerVerified' },
  { key: 'contracts_formed', label: 'adminIdentity.report.contractsFormed' },
  { key: 'rejected_by_rule', label: 'adminIdentity.report.rejectedByRule' },
  { key: 'declined', label: 'adminIdentity.report.declined' },
  { key: 'expired', label: 'adminIdentity.report.expired' },
  { key: 'failed', label: 'adminIdentity.report.failed' },
  { key: 'abandoned', label: 'adminIdentity.report.abandoned' },
  { key: 'in_progress', label: 'adminIdentity.report.inProgress' },
];

const th = 'px-2.5 py-2 text-start text-[11px] font-semibold text-ink-500 align-bottom';
const td = 'px-2.5 py-2 text-[12.5px] text-ink-900 align-top';

export default function AdminIdentityVerifications() {
  const t = useT();
  const { locale } = useI18n();
  const { configured } = useSupabaseAuth();

  const [month, setMonth] = useState<string>(() => currentRiyadhMonth());
  const [report, setReport] = useState<MonthlyReportRow[] | null>(null);
  const [log, setLog] = useState<VerificationLogRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [customerInput, setCustomerInput] = useState('');
  const [offerInput, setOfferInput] = useState('');
  const [evidence, setEvidence] = useState<ConsentEvidenceRow[] | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  const dateTime = useMemo(
    () =>
      new Intl.DateTimeFormat(locale === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Riyadh',
      }),
    [locale],
  );
  const fmt = (iso: string | null) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : dateTime.format(d);
  };
  const statusLabel = (status: string) => {
    const key = `adminIdentity.status.${status}`;
    const label = t(key);
    return label === key ? status : label;
  };
  const modeLabel = (mode: string) => {
    const key = `adminIdentity.mode.${mode}`;
    const label = t(key);
    return label === key ? mode : label;
  };

  useEffect(() => {
    const monthDate = monthToDate(month);
    if (!configured || !monthDate) {
      setReport([]);
      setLog([]);
      return;
    }
    let cancelled = false;
    setReport(null);
    setLog(null);
    setLoadError(null);
    Promise.all([fetchIdentityVerificationMonthlyReport(monthDate), fetchIdentityVerificationLog(monthDate)])
      .then(([r, l]) => {
        if (cancelled) return;
        setReport(r);
        setLog(l);
      })
      .catch((err) => {
        logEvent('rpc_failure', 'warn', { op: 'identity_verification_report' }, err);
        if (cancelled) return;
        setReport([]);
        setLog([]);
        setLoadError(translateError(err, t, 'adminIdentity.loadFailed'));
      });
    return () => {
      cancelled = true;
    };
    // `t` changes with the language only; the data does not depend on it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured, month, reloadKey]);

  const downloadLog = () => {
    if (!log) return;
    const L = (k: string) => t(`adminIdentity.log.${k}`);
    downloadCsv(
      `identity-verifications-${month}.csv`,
      toCsv(
        [
          'attempt_id',
          L('startedAt'),
          L('completedAt'),
          t('adminIdentity.report.mode'),
          L('method'),
          L('customer'),
          L('offer'),
          L('attemptNo'),
          L('status'),
          L('reason'),
          L('providerVerified'),
          L('callbacks'),
          L('contract'),
        ],
        log.map((r) => [
          r.attempt_id,
          r.started_at,
          r.completed_at,
          r.mode,
          r.method,
          r.customer_user_id,
          r.invoice_number,
          r.attempt_no,
          r.status,
          r.reason,
          r.provider_verified ? 'true' : 'false',
          r.callback_count,
          r.contract_number,
        ]),
      ),
    );
  };

  const searchEvidence = async () => {
    if (searching) return;
    const customer = customerInput.trim();
    const offer = offerInput.trim();
    setEvidenceError(null);
    if (!customer && !offer) {
      setEvidenceError(t('adminIdentity.evidence.needOne'));
      return;
    }
    if (customer && !UUID_RE.test(customer)) {
      setEvidenceError(t('adminIdentity.evidence.badCustomer'));
      return;
    }
    setSearching(true);
    try {
      let invoiceId: string | null = null;
      if (offer) {
        invoiceId = UUID_RE.test(offer) ? offer : await findInvoiceIdByNumber(offer);
        if (!invoiceId) {
          setEvidence(null);
          setEvidenceError(t('adminIdentity.evidence.offerNotFound'));
          return;
        }
      }
      setEvidence(await fetchIdentityConsentEvidence({ customerId: customer || null, invoiceId }));
    } catch (err) {
      logEvent('rpc_failure', 'warn', { op: 'identity_consent_evidence' }, err);
      setEvidence(null);
      setEvidenceError(translateError(err, t, 'adminIdentity.loadFailed'));
    } finally {
      setSearching(false);
    }
  };

  const downloadEvidence = () => {
    if (!evidence) return;
    const E = (k: string) => t(`adminIdentity.evidence.${k}`);
    downloadCsv(
      'identity-consent-evidence.csv',
      toCsv(
        [
          'consent_id',
          E('time'),
          E('customerLabel'),
          E('customer'),
          E('mobile'),
          E('offer'),
          E('version'),
          E('language'),
          E('text'),
          'attempt_id',
          E('outcome'),
          E('contract'),
        ],
        evidence.map((r) => [
          r.consent_id,
          r.consented_at,
          r.customer_user_id,
          r.customer_name,
          r.customer_mobile,
          r.invoice_number,
          r.text_version,
          r.locale,
          r.consent_text,
          r.attempt_id,
          r.attempt_status,
          r.contract_number,
        ]),
      ),
    );
  };

  return (
    <>
      <div className="print:hidden">
        <Header title={t('adminIdentity.title')} showBack />
      </div>
      <Screen padded={false} className="bg-canvas" onRefresh={() => setReloadKey((k) => k + 1)}>
        <div className="container-wide pt-5 pb-10 space-y-5">
          <div className="print:hidden space-y-5">
            <p className="text-[12.5px] text-ink-600 leading-relaxed">{t('adminIdentity.intro')}</p>

            <div className="max-w-[240px]">
              <FormField label={t('adminIdentity.month')}>
                <Input
                  type="month"
                  dir="ltr"
                  data-testid="idv-month"
                  value={month}
                  onChange={(e) => setMonth(e.target.value)}
                />
              </FormField>
            </div>

            {loadError && (
              <div role="alert" className="rounded-xl2 bg-danger-50 ring-1 ring-danger-500/25 px-3.5 py-2.5 text-[12.5px] text-danger-700">
                {loadError}
              </div>
            )}

            {/* ---- 1. the monthly counter ---- */}
            <section>
              <SectionHeader title={t('adminIdentity.report.title')} />
              {report === null ? (
                <PageSkeleton rows={1} />
              ) : report.length === 0 ? (
                <Card padded>
                  <div className="text-[12.5px] text-ink-500" data-testid="idv-report-empty">
                    {t('adminIdentity.report.empty')}
                  </div>
                </Card>
              ) : (
                <Card padded={false} className="overflow-x-auto">
                  <table className="w-full min-w-[860px] border-collapse" data-testid="idv-report">
                    <thead>
                      <tr className="border-b border-canvas-200">
                        <th className={th}>{t('adminIdentity.report.mode')}</th>
                        {REPORT_COLUMNS.map((c) => (
                          <th key={c.key} className={th}>
                            {t(c.label)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {report.map((r) => (
                        <tr key={`${r.month}-${r.mode}`} data-testid={`idv-report-row-${r.mode}`} className="border-b border-canvas-100 last:border-0">
                          <td className={td}>{modeLabel(r.mode)}</td>
                          {REPORT_COLUMNS.map((c) => (
                            <td key={c.key} className={`${td} num font-semibold`} data-col={c.key}>
                              {Number(r[c.key])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Card>
              )}
            </section>

            {/* ---- 2. the log of the month ---- */}
            <section>
              <div className="flex items-center justify-between gap-3">
                <SectionHeader title={t('adminIdentity.log.title')} />
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="idv-log-download"
                  disabled={!log || log.length === 0}
                  onClick={downloadLog}
                >
                  {t('adminIdentity.log.download')}
                </Button>
              </div>
              {log === null ? (
                <PageSkeleton rows={2} />
              ) : log.length === 0 ? (
                <Card padded>
                  <div className="text-[12.5px] text-ink-500">{t('adminIdentity.log.empty')}</div>
                </Card>
              ) : (
                <Card padded={false} className="overflow-x-auto">
                  <table className="w-full min-w-[980px] border-collapse" data-testid="idv-log">
                    <thead>
                      <tr className="border-b border-canvas-200">
                        <th className={th}>{t('adminIdentity.log.startedAt')}</th>
                        <th className={th}>{t('adminIdentity.log.completedAt')}</th>
                        <th className={th}>{t('adminIdentity.report.mode')}</th>
                        <th className={th}>{t('adminIdentity.log.customer')}</th>
                        <th className={th}>{t('adminIdentity.log.offer')}</th>
                        <th className={th}>{t('adminIdentity.log.attemptNo')}</th>
                        <th className={th}>{t('adminIdentity.log.status')}</th>
                        <th className={th}>{t('adminIdentity.log.reason')}</th>
                        <th className={th}>{t('adminIdentity.log.providerVerified')}</th>
                        <th className={th}>{t('adminIdentity.log.callbacks')}</th>
                        <th className={th}>{t('adminIdentity.log.contract')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {log.map((r) => (
                        <tr key={r.attempt_id} data-testid="idv-log-row" className="border-b border-canvas-100 last:border-0">
                          <td className={`${td} num`}>{fmt(r.started_at)}</td>
                          <td className={`${td} num`}>{fmt(r.completed_at)}</td>
                          <td className={td}>{modeLabel(r.mode)}</td>
                          <td className={`${td} num text-[11px]`} dir="ltr">{r.customer_user_id}</td>
                          <td className={`${td} num`} dir="ltr">{r.invoice_number}</td>
                          <td className={`${td} num`}>{r.attempt_no}</td>
                          <td className={td}>{statusLabel(r.status)}</td>
                          <td className={`${td} num text-[11.5px]`} dir="ltr">{r.reason ?? '—'}</td>
                          <td className={td}>{t(r.provider_verified ? 'adminIdentity.log.yes' : 'adminIdentity.log.no')}</td>
                          <td className={`${td} num`}>{r.callback_count ?? '—'}</td>
                          <td className={`${td} num`} dir="ltr">{r.contract_number ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Card>
              )}
            </section>
          </div>

          {/* ---- 3. the evidence of consent ---- */}
          <section>
            <SectionHeader title={t('adminIdentity.evidence.title')} />
            <Card padded className="space-y-3 print:hidden">
              <p className="text-[12.5px] text-ink-600 leading-relaxed">{t('adminIdentity.evidence.intro')}</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <FormField label={t('adminIdentity.evidence.customerLabel')}>
                  <Input
                    dir="ltr"
                    data-testid="idv-evidence-customer"
                    value={customerInput}
                    onChange={(e) => setCustomerInput(e.target.value)}
                    autoComplete="off"
                  />
                </FormField>
                <FormField label={t('adminIdentity.evidence.offerLabel')}>
                  <Input
                    dir="ltr"
                    data-testid="idv-evidence-offer"
                    value={offerInput}
                    onChange={(e) => setOfferInput(e.target.value)}
                    autoComplete="off"
                  />
                </FormField>
              </div>
              {evidenceError && (
                <div role="alert" data-testid="idv-evidence-error" className="text-[12.5px] text-danger-700">
                  {evidenceError}
                </div>
              )}
              <Button data-testid="idv-evidence-search" loading={searching} disabled={searching} onClick={() => void searchEvidence()}>
                {t('adminIdentity.evidence.search')}
              </Button>
            </Card>

            {evidence !== null && (
              <div className="mt-3 space-y-3">
                {evidence.length === 0 ? (
                  <Card padded>
                    <div className="text-[12.5px] text-ink-500" data-testid="idv-evidence-empty">
                      {t('adminIdentity.evidence.empty')}
                    </div>
                  </Card>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-2 print:hidden">
                      <Button size="sm" variant="secondary" data-testid="idv-evidence-print" onClick={() => window.print()}>
                        {t('adminIdentity.evidence.print')}
                      </Button>
                      <Button size="sm" variant="secondary" data-testid="idv-evidence-download" onClick={downloadEvidence}>
                        {t('adminIdentity.evidence.download')}
                      </Button>
                    </div>
                    <Card padded={false} className="overflow-x-auto">
                      <table className="w-full min-w-[980px] border-collapse" data-testid="idv-evidence">
                        <thead>
                          <tr className="border-b border-canvas-200">
                            <th className={th}>{t('adminIdentity.evidence.customer')}</th>
                            <th className={th}>{t('adminIdentity.evidence.mobile')}</th>
                            <th className={th}>{t('adminIdentity.evidence.offer')}</th>
                            <th className={th}>{t('adminIdentity.evidence.time')}</th>
                            <th className={th}>{t('adminIdentity.evidence.version')}</th>
                            <th className={th}>{t('adminIdentity.evidence.text')}</th>
                            <th className={th}>{t('adminIdentity.evidence.outcome')}</th>
                            <th className={th}>{t('adminIdentity.evidence.contract')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {evidence.map((r) => (
                            <tr key={r.consent_id} data-testid="idv-evidence-row" className="border-b border-canvas-100 last:border-0">
                              <td className={td}>
                                <div className="font-semibold">{r.customer_name ?? '—'}</div>
                                <div className="num text-[10.5px] text-ink-400" dir="ltr">{r.customer_user_id}</div>
                              </td>
                              <td className={`${td} num`} dir="ltr">{r.customer_mobile ?? '—'}</td>
                              <td className={`${td} num`} dir="ltr">{r.invoice_number}</td>
                              <td className={`${td} num`}>{fmt(r.consented_at)}</td>
                              <td className={`${td} num`} dir="ltr">{r.text_version}</td>
                              <td className={`${td} min-w-[260px] leading-relaxed`} dir={r.locale === 'en' ? 'ltr' : 'rtl'}>
                                {r.consent_text}
                              </td>
                              <td className={td}>{statusLabel(r.attempt_status)}</td>
                              <td className={`${td} num`} dir="ltr">{r.contract_number ?? '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </Card>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
      </Screen>
    </>
  );
}
