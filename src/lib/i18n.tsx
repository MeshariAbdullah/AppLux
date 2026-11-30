import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import ar from '@/locales/ar.json';
import en from '@/locales/en.json';
import { gregorianLocale } from '@/lib/format/date';

export type Locale = 'ar' | 'en';
export type Direction = 'rtl' | 'ltr';

/** A translation is a string, or — for a count that changes the wording
 *  (Arabic: يوم واحد / يومان / 3 أيام / 11 يومًا) — one string per plural
 *  category of Intl.PluralRules ('zero' | 'one' | 'two' | 'few' | 'many' |
 *  'other'; 'other' is required). The count is the variable `count`, or
 *  `days` where the key uses that name. */
type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
type DictNode = string | PluralForms | { [key: string]: DictNode };
type Dict = { [key: string]: DictNode };
const dictionaries: Record<Locale, Dict> = { ar: ar as Dict, en: en as Dict };

const STORAGE_KEY = 'applux.locale';
const DEFAULT_LOCALE: Locale = 'ar';

type I18nContextValue = {
  locale: Locale;
  dir: Direction;
  t: (key: string, vars?: Record<string, string | number>) => string;
  setLocale: (l: Locale) => void;
  toggleLocale: () => void;
  formatNumber: (n: number, opts?: Intl.NumberFormatOptions) => string;
  formatCurrency: (n: number) => string;
  formatDate: (d: Date | string | number, opts?: Intl.DateTimeFormatOptions) => string;
};

const I18nContext = createContext<I18nContextValue | null>(null);

const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;

function isPluralForms(node: unknown): node is PluralForms {
  if (!node || typeof node !== 'object') return false;
  const keys = Object.keys(node as object);
  return (
    keys.includes('other') &&
    keys.every((k) => (PLURAL_CATEGORIES as readonly string[]).includes(k)) &&
    keys.every((k) => typeof (node as Record<string, unknown>)[k] === 'string')
  );
}

/** Pick the plural form for a count; exported for the unit test. */
export function pickPlural(
  forms: PluralForms,
  locale: Locale,
  count: number,
): string {
  const category = new Intl.PluralRules(locale === 'ar' ? 'ar' : 'en').select(count);
  return forms[category] ?? forms.other;
}

function resolveKey(
  dict: Dict,
  key: string,
  locale: Locale,
  vars?: Record<string, string | number>,
): string | undefined {
  const parts = key.split('.');
  let node: unknown = dict;
  for (const p of parts) {
    if (node && typeof node === 'object' && p in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[p];
    } else {
      return undefined;
    }
  }
  if (typeof node === 'string') return node;
  if (isPluralForms(node)) {
    const n = Number(vars?.count ?? vars?.days);
    return Number.isFinite(n) ? pickPlural(node, locale, n) : node.other;
  }
  return undefined;
}

function interpolate(template: string, vars?: Record<string, string | number>) {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
}

function readStoredLocale(): Locale {
  if (typeof window === 'undefined') return DEFAULT_LOCALE;
  const stored = window.localStorage.getItem(STORAGE_KEY);
  return stored === 'ar' || stored === 'en' ? stored : DEFAULT_LOCALE;
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readStoredLocale);
  const dir: Direction = locale === 'ar' ? 'rtl' : 'ltr';

  useEffect(() => {
    const html = document.documentElement;
    html.lang = locale;
    html.dir = dir;
    try {
      window.localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      /* storage unavailable */
    }
  }, [locale, dir]);

  const setLocale = useCallback((l: Locale) => setLocaleState(l), []);
  const toggleLocale = useCallback(
    () => setLocaleState((prev) => (prev === 'ar' ? 'en' : 'ar')),
    [],
  );

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => {
      const dict = dictionaries[locale];
      const fallback = dictionaries.en;
      const value =
        resolveKey(dict, key, locale, vars) ?? resolveKey(fallback, key, 'en', vars) ?? key;
      return interpolate(value, vars);
    },
    [locale],
  );

  // Product rule: English (Latin) digits in both languages — "500", not
  // "٥٠٠". `-u-nu-latn` keeps the Arabic currency label and grouping.
  const intlLocale = locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US';

  const formatNumber = useCallback(
    (n: number, opts?: Intl.NumberFormatOptions) =>
      new Intl.NumberFormat(intlLocale, opts).format(n),
    [intlLocale],
  );

  const formatCurrency = useCallback(
    (n: number) =>
      new Intl.NumberFormat(intlLocale, {
        style: 'currency',
        currency: 'SAR',
        maximumFractionDigits: 0,
      }).format(n),
    [intlLocale],
  );

  // Dates NEVER use `intlLocale`: bare 'ar-SA' resolves to the Islamic
  // (Hijri) calendar on iOS/older ICU. Product rule is Gregorian-only
  // in both languages — see src/lib/format/date.ts.
  const formatDate = useCallback(
    (d: Date | string | number, opts?: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(gregorianLocale(locale), opts ?? { dateStyle: 'medium' }).format(
        new Date(d),
      ),
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, dir, t, setLocale, toggleLocale, formatNumber, formatCurrency, formatDate }),
    [locale, dir, t, setLocale, toggleLocale, formatNumber, formatCurrency, formatDate],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside <LanguageProvider>');
  return ctx;
}

export function useT() {
  return useI18n().t;
}
