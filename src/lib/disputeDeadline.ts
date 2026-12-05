// =====================================================================
// Customer response deadline — display-state derivation shared by the
// customer, merchant, and admin dispute screens (20260502125400).
//
// The SERVER is authoritative (the sweeper escalates and the RPCs
// refuse late responses with P0212); this helper only decides what the
// UI shows between sweeps, the same clock-derivation pattern the offer
// expiry uses. Dependency-free so it bundles standalone for Node tests.
// =====================================================================

export type CustomerDeadlineState =
  /** No deadline applies (legacy row, or the case is past the
   *  awaiting-customer phase without a recorded non-response). */
  | 'none'
  /** Awaiting the customer; the 48h window is still open. */
  | 'active'
  /** Window passed, sweeper hasn't stamped the record yet — responses
   *  are already refused server-side (P0212). */
  | 'expired'
  /** Non-response documented; the case moved to Lend review. */
  | 'recorded';

export type DeadlineCaseLike = {
  dispute_phase: string;
  customer_response_deadline?: string | null;
  customer_no_response_recorded_at?: string | null;
};

export function customerDeadlineState(
  kase: DeadlineCaseLike,
  nowMs: number,
): CustomerDeadlineState {
  if (kase.customer_no_response_recorded_at) return 'recorded';
  if (kase.dispute_phase !== 'awaiting_customer') return 'none';
  const deadline = kase.customer_response_deadline;
  if (!deadline) return 'none'; // legacy case without a deadline
  const t = new Date(deadline).getTime();
  if (!Number.isFinite(t)) return 'none';
  return nowMs < t ? 'active' : 'expired';
}

// =====================================================================
// 20260502132100 — every step of a claim has a deadline, and the end of
// a claim settles the rental.
//
// The SERVER decides (the 15-minute job moves a step whose deadline
// passed; until it has, a late answer is accepted). These helpers only
// name the step the claim is waiting on, for the three claim screens
// and the notifications. Dependency-free, like the rest of this file.
// =====================================================================

/** The step a claim is waiting on. `lend_preparing` has no deadline. */
export type ClaimStep =
  | 'customer_response'
  | 'direct_response'
  | 'direct_proposal'
  | 'lend_preparing'
  | 'lend_proposal';

export type ClaimParty = 'customer' | 'merchant';

export type ClaimStepProposalLike = {
  kind: string;
  status: string;
  proposed_by_party: string;
  dispute_proposal_responses?: { party: string; accepted?: boolean | null }[] | null;
};

export type ClaimStepCaseLike = DeadlineCaseLike & {
  status?: string | null;
  step_deadline_at?: string | null;
};

export type ClaimStepInfo = {
  step: ClaimStep;
  /** Whose act the step waits for. `lend` = Lend prepares its proposal. */
  awaited: ClaimParty[] | 'lend';
  /** ISO time, or null (no deadline: Lend's own step, or a row from
   *  before the migration). */
  deadline: string | null;
  /** The deadline passed and the job has not taken the step yet. */
  overdue: boolean;
  /** Lend's proposal only (20260502132200): the answers already given —
   *  the merchant's answer decides the end. */
  lendAnswers?: { customer: boolean | null; merchant: boolean | null };
};

function validIso(v: string | null | undefined): string | null {
  if (!v) return null;
  return Number.isFinite(new Date(v).getTime()) ? v : null;
}

/** The step an OPEN claim is waiting on, from canonical server state
 *  (phase + real proposal/response rows). Null once the claim ended. */
export function claimStepInfo(
  kase: ClaimStepCaseLike,
  proposals: ClaimStepProposalLike[],
  nowMs: number,
): ClaimStepInfo | null {
  const done = (deadline: string | null, step: ClaimStep, awaited: ClaimStepInfo['awaited']): ClaimStepInfo => ({
    step,
    awaited,
    deadline,
    overdue: deadline != null && nowMs >= new Date(deadline).getTime(),
  });
  if (kase.dispute_phase === 'awaiting_customer') {
    return done(validIso(kase.customer_response_deadline), 'customer_response', ['customer']);
  }
  if (kase.dispute_phase === 'direct_settlement') {
    const pending = proposals.find((p) => p.kind === 'direct' && p.status === 'pending');
    if (pending) {
      const other: ClaimParty = pending.proposed_by_party === 'customer' ? 'merchant' : 'customer';
      return done(validIso(kase.step_deadline_at), 'direct_response', [other]);
    }
    return done(validIso(kase.step_deadline_at), 'direct_proposal', ['customer', 'merchant']);
  }
  if (kase.dispute_phase === 'lend_mediation') {
    const pending = proposals.find((p) => p.kind === 'lend' && p.status === 'pending');
    if (!pending) return done(null, 'lend_preparing', 'lend');
    const responses = pending.dispute_proposal_responses ?? [];
    const answered = new Set(responses.map((r) => r.party));
    const awaited = (['customer', 'merchant'] as ClaimParty[]).filter((p) => !answered.has(p));
    const answerOf = (party: ClaimParty): boolean | null => {
      const r = responses.find((x) => x.party === party);
      return r ? r.accepted !== false : null;
    };
    return {
      ...done(validIso(kase.step_deadline_at), 'lend_proposal', awaited),
      lendAnswers: { customer: answerOf('customer'), merchant: answerOf('merchant') },
    };
  }
  return null;
}

/** How the viewer stands to the step: it waits for the viewer's own act
 *  ('you'), for the other party ('other'), for both parties ('both'),
 *  or for Lend ('lend'). The administrator's view names the parties. */
export type ClaimStepStance = 'you' | 'other' | 'both' | 'lend';

export function claimStepStance(info: ClaimStepInfo, viewer: ClaimParty): ClaimStepStance {
  if (info.awaited === 'lend') return 'lend';
  if (info.awaited.length === 2) return 'both';
  return info.awaited[0] === viewer ? 'you' : 'other';
}

/** Dictionary key of the step text for a viewer:
 *  disputes.steps.<viewer>.<step>[_<stance>].  One text per situation. */
export function claimStepTextKey(
  info: ClaimStepInfo,
  viewer: ClaimParty | 'admin',
): string {
  if (viewer === 'admin') {
    if (info.awaited === 'lend') return 'disputes.steps.admin.lend_preparing';
    const who = info.awaited.length === 2 ? 'both' : info.awaited[0];
    return `disputes.steps.admin.${info.step}_${who}`;
  }
  const stance = claimStepStance(info, viewer);
  if (info.step === 'lend_preparing') return `disputes.steps.${viewer}.lend_preparing`;
  // 20260502132200 — at Lend's proposal the merchant's answer decides the
  // end; the text follows the answers already given.
  if (info.step === 'lend_proposal' && info.lendAnswers) {
    const { customer, merchant } = info.lendAnswers;
    if (viewer === 'customer') {
      if (customer === null) {
        return merchant === true
          ? 'disputes.steps.customer.lend_proposal_you_merchant_accepted'
          : 'disputes.steps.customer.lend_proposal_you';
      }
      return customer
        ? 'disputes.steps.customer.lend_proposal_other_accepted'
        : 'disputes.steps.customer.lend_proposal_other_rejected';
    }
    if (merchant === null) {
      if (customer === true) return 'disputes.steps.merchant.lend_proposal_you_customer_accepted';
      if (customer === false) return 'disputes.steps.merchant.lend_proposal_you_customer_rejected';
      return 'disputes.steps.merchant.lend_proposal_you';
    }
    return 'disputes.steps.merchant.lend_proposal_other';
  }
  if (info.step === 'customer_response') return `disputes.steps.${viewer}.customer_response`;
  if (info.step === 'direct_proposal') return `disputes.steps.${viewer}.direct_proposal`;
  // direct_response / lend_proposal: mine to answer, or the other party's
  return `disputes.steps.${viewer}.${info.step}_${stance === 'you' || stance === 'both' ? 'you' : 'other'}`;
}

/** The reminder (notification 'dispute_deadline_reminder', metadata
 *  { step, deadline }) is sent only to whoever is awaited, so its copy
 *  speaks to "you". One copy key per step and per side; an unknown step
 *  falls back to a neutral reminder — never a raw key. */
export const REMINDER_STEPS = ['customer_response', 'direct_response', 'direct_proposal', 'lend_proposal'] as const;
export type ReminderStep = (typeof REMINDER_STEPS)[number];

export function disputeReminderCopyKey(metadata: unknown, role: ClaimParty): string {
  const step =
    metadata && typeof metadata === 'object' ? (metadata as { step?: unknown }).step : undefined;
  if (typeof step === 'string' && (REMINDER_STEPS as readonly string[]).includes(step)) {
    // only the customer is ever reminded of the first response
    if (step === 'customer_response') return 'dispute_deadline_reminder_customer_response';
    return `dispute_deadline_reminder_${step}${role === 'merchant' ? '_merchant' : ''}`;
  }
  return 'dispute_deadline_reminder';
}

/** 'dispute_moved_to_lend' is written both when the two rounds were used
 *  up and (metadata { reason: 'no_response' }) when a party stayed
 *  silent: the copy must not say "the two rounds ended" for a silence. */
export function movedToLendCopyKey(metadata: unknown): string {
  const reason =
    metadata && typeof metadata === 'object' ? (metadata as { reason?: unknown }).reason : undefined;
  return reason === 'no_response' ? 'dispute_moved_to_lend_no_response' : 'dispute_moved_to_lend';
}

/** How a rental was ended by its claim, from the contract row:
 *  'settled' (agreement — the customer's amount fully released),
 *  'unresolved' (no agreement — "ended in dispute", the claim amount
 *  stays held), or null (not ended by a claim). */
export type ClaimEnd = 'settled' | 'unresolved' | 'dropped';

export function contractEndedByClaim(
  closureReason: string | null | undefined,
  closureVia?: string | null,
): ClaimEnd | null {
  if (closureReason === 'dispute_unresolved') return 'unresolved';
  if (closureReason === 'dispute_settled') return 'settled';
  // 20260502132200 — the merchant did not answer Lend's proposal in time:
  // the claim dropped, the rental closed, everything released.
  if (closureReason === 'claim_dropped') return 'dropped';
  // a reason is always written with via 'dispute'; a row that says
  // 'dispute' without one of the two reasons is not interpreted
  void closureVia;
  return null;
}

/** The unreleased held amounts of a customer (rows of
 *  contract_dispute_holds). The total is PART of the used amount the
 *  eligibility already shows — a line of its own, never subtracted
 *  again. */
export type DisputeHoldLike = {
  contract_id: string;
  held_amount: number | string;
  released_at?: string | null;
};

export function unreleasedHolds<T extends DisputeHoldLike>(rows: T[]): T[] {
  return rows.filter((r) => r.released_at == null && Number(r.held_amount) > 0);
}

export function heldTotal(rows: DisputeHoldLike[]): number {
  return unreleasedHolds(rows).reduce((sum, r) => sum + Number(r.held_amount), 0);
}

/** The amount a claim would leave held without agreement: the claim
 *  amount, never above the item value (the database's rule). */
export function prospectiveHeld(claimAmount: unknown, itemValue: unknown): number {
  const claim = Math.max(0, Number(claimAmount) || 0);
  const item = Number(itemValue);
  return Number.isFinite(item) && item > 0 ? Math.min(claim, item) : claim;
}

// =====================================================================
// 20260502132200 — what is held, and how a held amount is released.
// =====================================================================

/** The basis of a held amount: the claim amount (the merchant refused
 *  Lend's proposal, or an earlier rule), or the amount of Lend's
 *  proposal the merchant accepted. Rows from before the migration have
 *  no basis: they hold the claim amount. */
export type HoldBasis = 'claim_amount' | 'lend_proposal';

export function holdBasisOf(row: { hold_basis?: string | null } | null | undefined): HoldBasis {
  return row?.hold_basis === 'lend_proposal' ? 'lend_proposal' : 'claim_amount';
}

/** Whether a held amount is still held (not released). */
export function holdIsHeld(row: { held_amount: number | string; released_at?: string | null } | null | undefined): boolean {
  return Boolean(row) && row!.released_at == null && Number(row!.held_amount) > 0;
}

/** The request of a rental that is still with Lend or the other party, if any. */
export function openHoldRequest<T extends { status: string }>(requests: T[]): T | null {
  return requests.find((r) => r.status === 'pending_review' || r.status === 'awaiting_response') ?? null;
}

/** A 'dispute_hold_*' notification's copy key per party and metadata. */
export function disputeHoldNotificationKey(type: string, metadata: unknown, role: ClaimParty): string {
  const m = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : {};
  if (type === 'dispute_hold_released') {
    const by = m.released_by === 'lend' ? 'lend' : 'merchant';
    return `dispute_hold_released_${by}${role === 'merchant' ? '_merchant' : ''}`;
  }
  if (type === 'dispute_hold_request_forwarded') {
    return m.role === 'respond' ? 'dispute_hold_request_forwarded_respond' : 'dispute_hold_request_forwarded_informed';
  }
  if (type === 'dispute_hold_request_rejected') {
    const mine = m.requested_by === role;
    return mine ? 'dispute_hold_request_rejected_mine' : 'dispute_hold_request_rejected_other';
  }
  if (type === 'dispute_claim_dropped') {
    return role === 'merchant' ? 'dispute_claim_dropped_merchant' : 'dispute_claim_dropped';
  }
  return type;
}

/** The notification types about a held amount (20260502132200): they
 *  carry metadata.contract_id and open that rental's page. */
export const DISPUTE_HOLD_NOTIFICATION_TYPES = [
  'dispute_hold_released',
  'dispute_hold_request_forwarded',
  'dispute_hold_request_rejected',
  'dispute_hold_request_reminder',
] as const;

export function disputeHoldNotificationContract(type: string, metadata: unknown): string | null {
  if (!(DISPUTE_HOLD_NOTIFICATION_TYPES as readonly string[]).includes(type)) return null;
  const id = metadata && typeof metadata === 'object' ? (metadata as { contract_id?: unknown }).contract_id : null;
  return typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/** The values a held-amount notification's copy may name. */
export function disputeHoldNotificationVars(
  metadata: unknown,
  formatCurrency: (n: number) => string,
  formatDeadline: (iso: string) => string,
): Record<string, string> {
  const m = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : {};
  const amount = Number(m.amount);
  return {
    amount: Number.isFinite(amount) && amount > 0 ? formatCurrency(amount) : '',
    reason: typeof m.reason === 'string' ? m.reason : '',
    deadline: typeof m.deadline === 'string' ? formatDeadline(m.deadline) : '',
  };
}
