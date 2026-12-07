import { StatusChip } from '@/components/ui';
import { BadgeCheckIcon } from '@/components/icons';
import { useI18n, useT } from '@/lib/i18n';
import {
  formatContractDate,
  idExpiryLabelKey,
  isNafathVerifiedContract,
  type VerifiedLesseeSource,
} from '@/lib/identityVerification';

// =====================================================================
// The lessee of a contract formed by an identity verified through
// Nafath (20260502132400): the badge «موثّق عبر نفاذ» and what Nafath
// returned and the contract keeps — the name (Arabic, English), the
// full identity number, the date of birth, the expiry date of the
// identity card or residence permit, and the nationality.
//
// Shown only on a CONTRACT (it exists only after a successful
// verification). Nothing of this is shown to a merchant before that.
// =====================================================================

export function NafathVerifiedBadge({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  const t = useT();
  return (
    <span data-testid="nafath-verified-badge" className="inline-flex">
      <StatusChip
        size={size}
        tone="success"
        dot={false}
        icon={<BadgeCheckIcon size={13} />}
        label={t('idv.contract.badge')}
      />
    </span>
  );
}

export type VerifiedLesseeRow = { key: string; label: string; value: string; ltr: boolean };

/** The rows of a verified lessee, in the reader's language. The same
 *  list feeds the screens and the exported contract. */
export function verifiedLesseeRows(
  row: VerifiedLesseeSource,
  t: (key: string, vars?: Record<string, string | number>) => string,
  locale: 'ar' | 'en',
  opts?: { withName?: boolean; withNationalId?: boolean },
): VerifiedLesseeRow[] {
  const out: VerifiedLesseeRow[] = [];
  if (opts?.withName && row.lessee_legal_name) {
    out.push({ key: 'name', label: t('review.contract.partyFullName'), value: row.lessee_legal_name, ltr: false });
  }
  if (row.lessee_name_en) {
    out.push({ key: 'name-en', label: t('idv.contract.nameEn'), value: row.lessee_name_en, ltr: true });
  }
  if (opts?.withNationalId && row.lessee_national_id) {
    out.push({ key: 'national-id', label: t('idv.contract.nationalId'), value: row.lessee_national_id, ltr: true });
  }
  const dob = formatContractDate(row.lessee_date_of_birth, locale);
  if (dob) out.push({ key: 'dob', label: t('idv.contract.dateOfBirth'), value: dob, ltr: false });
  const expiry = formatContractDate(row.lessee_id_expiry_date, locale);
  if (expiry) {
    out.push({ key: 'id-expiry', label: t(idExpiryLabelKey(row.lessee_id_type)), value: expiry, ltr: false });
  }
  const nationality =
    (locale === 'en' ? row.lessee_nationality_en : row.lessee_nationality) ??
    row.lessee_nationality ??
    row.lessee_nationality_en ??
    null;
  if (nationality) out.push({ key: 'nationality', label: t('idv.contract.nationality'), value: nationality, ltr: false });
  return out;
}

export function VerifiedLesseeDetails({
  row,
  withName = false,
  withNationalId = false,
}: {
  row: VerifiedLesseeSource | null | undefined;
  /** Also list the Arabic name (pages that do not show it elsewhere). */
  withName?: boolean;
  /** Also list the full identity number (pages that do not show it
   *  elsewhere). */
  withNationalId?: boolean;
}) {
  const t = useT();
  const { locale } = useI18n();
  if (!row || !isNafathVerifiedContract(row)) return null;
  const rows = verifiedLesseeRows(row, t, locale, { withName, withNationalId });
  return (
    <div data-testid="verified-lessee" className="space-y-2.5">
      <NafathVerifiedBadge />
      {rows.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
          {rows.map((r) => (
            <div key={r.key} data-testid={`verified-lessee-${r.key}`} className="min-w-0">
              <dt className="text-[11.5px] font-medium uppercase tracking-wide text-ink-400">{r.label}</dt>
              <dd
                className={`mt-0.5 text-[13.5px] font-semibold text-ink-900 leading-relaxed break-words${r.ltr ? ' num' : ''}`}
                dir={r.ltr ? 'ltr' : undefined}
              >
                {r.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
