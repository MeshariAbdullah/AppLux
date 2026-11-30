// =====================================================================
// The receipt time a merchant states when closing a rental directly
// (migration 20260502131650). PURE logic — unit-tested directly.
//
// The database is the authority (P0198 / P0199); this module only keeps
// the page from sending a value the database is known to refuse, and
// decides what is sent:
//
//   "now"      -> NO receipt time is sent. The database records the time
//                 of the closing action with its own clock, so a device
//                 clock that runs fast or slow cannot make "now" invalid.
//                 It is also the call every earlier client makes.
//   "earlier"  -> the chosen instant, as ISO-8601 UTC.
// =====================================================================

export type ReceiptChoice = 'now' | 'earlier';

export type ReceiptTimeIssue = 'required' | 'future' | 'beforeReceipt';

export type ReceiptTimeCheck =
  | { ok: true; receivedAt: string | null }
  | { ok: false; issue: ReceiptTimeIssue };

/** The picker's value contract: "YYYY-MM-DDTHH:MM" in the device's time
 *  zone. Returns null when empty or unparseable. */
export function parseDateTimeLocalValue(value: string): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** "YYYY-MM-DDTHH:MM" for an instant, in the device's time zone. */
export function dateTimeLocalValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

/** The earliest receipt time the database accepts: the later of the
 *  contract's acceptance and the customer's confirmed receipt of the
 *  item. Null when neither is known (the database still checks). */
export function receiptTimeFloorMs(
  acceptedAt: string | null | undefined,
  receiptConfirmedAt: string | null | undefined,
): number | null {
  const a = acceptedAt ? new Date(acceptedAt).getTime() : NaN;
  const b = receiptConfirmedAt ? new Date(receiptConfirmedAt).getTime() : NaN;
  if (Number.isNaN(a) && Number.isNaN(b)) return null;
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return Math.max(a, b);
}

/**
 * What the close sends for the merchant's choice.
 *  - 'now'      → receivedAt null (nothing is sent)
 *  - 'earlier'  → the chosen instant; refused here when missing, in the
 *                 future, or before the customer received the item. An
 *                 instant AFTER the rental's end is valid: an item can
 *                 come back late.
 */
export function checkReceiptTime(
  choice: ReceiptChoice,
  value: string,
  nowMs: number,
  floorMs: number | null,
): ReceiptTimeCheck {
  if (choice === 'now') return { ok: true, receivedAt: null };
  const parsed = parseDateTimeLocalValue(value);
  if (!parsed) return { ok: false, issue: 'required' };
  const ms = parsed.getTime();
  if (ms > nowMs) return { ok: false, issue: 'future' };
  if (floorMs !== null && ms < floorMs) return { ok: false, issue: 'beforeReceipt' };
  return { ok: true, receivedAt: parsed.toISOString() };
}

/** The arguments of close_rental_contract. p_received_at is included
 *  ONLY when a time was stated, so that a close "now" is the same call
 *  a database without 20260502131650 understands. */
export function closeRentalArgs(
  contractId: string,
  note: string | null | undefined,
  receivedAt: string | null | undefined,
): { p_contract_id: string; p_note: string | null; p_received_at?: string } {
  const args: { p_contract_id: string; p_note: string | null; p_received_at?: string } = {
    p_contract_id: contractId,
    p_note: note && note.trim() !== '' ? note.trim() : null,
  };
  if (receivedAt) args.p_received_at = receivedAt;
  return args;
}
