// =====================================================================
// The contractual end instant of a rental, and what the merchant's
// lists say from it ("due soon", "overdue").
//
// The rental ends at ONE instant — the start plus the rental days × 24
// hours — exactly as the database computes it (contract_rental_end_at):
//
//     coalesce(offer.starts_at, contract.created_at)
//       + (end_date − start_date) × 24 hours
//
// Only the DIFFERENCE of the two stored calendar dates is used. Both
// dates of a contract accepted before 20260502131600 can be one day
// early (they were UTC days); their difference is still the number of
// rental days, so the instant is reliable for those contracts too.
//
// "Overdue" is decided against that instant, never against a calendar
// day:   now >  end  → overdue        (at the exact instant: not yet)
//        end − now <= 5 × 24 h → due soon
//
// Display only. No function of the database reads any of this, and it
// has no fee, refund or payment effect. Pure functions, no I/O.
// =====================================================================

const DAY_MS = 86_400_000;
export const DUE_SOON_MS = 5 * DAY_MS;

/** 'YYYY-MM-DD' (a stored calendar date) as a UTC day number × DAY_MS. */
function dateOnlyUtcMs(value: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? ms : null;
}

export type RentalEndInput = {
  /** The offer's start instant. `null` = the offer has no start time
   *  (the acceptance time then starts the rental, as in the database).
   *  `undefined` = NOT KNOWN here (not loaded, or the read failed). */
  startsAt: string | null | undefined;
  /** rental_contracts.created_at — the acceptance. */
  acceptedAt: string | null | undefined;
  /** rental_contracts.start_date / end_date ('YYYY-MM-DD'). */
  startDate: string | null | undefined;
  endDate: string | null | undefined;
};

/**
 * The contractual end instant in epoch milliseconds, or `null` when it
 * cannot be established reliably: the offer's start is not known, a
 * value does not parse, or the dates are inconsistent. Never a guess.
 */
export function contractRentalEndMs(input: RentalEndInput): number | null {
  if (input.startsAt === undefined) return null;
  const base = Date.parse(input.startsAt ?? input.acceptedAt ?? '');
  const start = dateOnlyUtcMs(input.startDate);
  const end = dateOnlyUtcMs(input.endDate);
  if (!Number.isFinite(base) || start === null || end === null || end < start) return null;
  return base + Math.round((end - start) / DAY_MS) * DAY_MS;
}

export type RentalTiming = 'active' | 'due-soon' | 'overdue';

/** The timing of a running rental against its end instant. */
export function rentalTiming(endMs: number, nowMs: number): RentalTiming {
  if (nowMs > endMs) return 'overdue';
  if (endMs - nowMs <= DUE_SOON_MS) return 'due-soon';
  return 'active';
}

/**
 * When the end instant is NOT known, only what is certain is said. The
 * end instant always lies before the end of the UTC day after the
 * stored end date begins — for dates stored as Riyadh days and for the
 * older UTC days alike — so "overdue" is claimed only from
 * end_date + 24 h (UTC). Before that the rental is shown "due soon"
 * near its end date, never "overdue".
 */
export function rentalTimingWithoutInstant(
  endDate: string | null | undefined,
  nowMs: number,
): RentalTiming {
  const end = dateOnlyUtcMs(endDate);
  if (end === null) return 'active';
  if (nowMs >= end + DAY_MS) return 'overdue';
  if (end - nowMs <= DUE_SOON_MS) return 'due-soon';
  return 'active';
}

/** Day, month and time of day — short enough for one list line. */
export const END_INSTANT_FORMAT: Intl.DateTimeFormatOptions = {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
};

/**
 * The end of a rental as the lists print it: the contractual end
 * instant with its time of day when it is known, otherwise the stored
 * end date. `format` is the app's date formatter.
 */
export function formatRentalEnd(
  rental: { endAt?: string | null; endDate: string },
  format: (d: string, opts?: Intl.DateTimeFormatOptions) => string,
): string {
  return rental.endAt
    ? format(rental.endAt, END_INSTANT_FORMAT)
    : format(rental.endDate);
}
