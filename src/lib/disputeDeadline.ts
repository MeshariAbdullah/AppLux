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
  dispute_proposal_responses?: { party: string }[] | null;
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
    const answered = new Set((pending.dispute_proposal_responses ?? []).map((r) => r.party));
    const awaited = (['customer', 'merchant'] as ClaimParty[]).filter((p) => !answered.has(p));
    return done(validIso(kase.step_deadline_at), 'lend_proposal', awaited);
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
export type ClaimEnd = 'settled' | 'unresolved';

export function contractEndedByClaim(
  closureReason: string | null | undefined,
  closureVia?: string | null,
): ClaimEnd | null {
  if (closureReason === 'dispute_unresolved') return 'unresolved';
  if (closureReason === 'dispute_settled') return 'settled';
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
