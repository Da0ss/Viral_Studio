// Client-safe plan catalogue for the pricing page and Stripe Checkout.
// budgetUsd is an internal cost limit and must never be shown to clients.
// The authoritative budget, generation limit and KZT price live in private.billing_plans;
// keep these numbers in step with migrations 20261205120000, 20261206140000, 20261213050000 and 20261213180000
// (tests/unit/billing.test.ts). generationLimit is the number of videos per period on every plan.
// maxModelCostUsd is the most one video may cost on the plan (null: any model), from migrations
// 20261213170000 and 20261213180000: Free has 1 video on the $1 budget, so Kling ($0.70) fits and Seedance does not.
export const billingPlans = [
  { id: 'free', priceUsd: 0, priceKzt: 0, budgetUsd: 1, generationLimit: 1, maxModelCostUsd: 1 },
  { id: 'pro', priceUsd: 10, priceKzt: 5000, budgetUsd: 7, generationLimit: 5, maxModelCostUsd: null },
  { id: 'studio', priceUsd: 20, priceKzt: 10000, budgetUsd: 14, generationLimit: 10, maxModelCostUsd: null },
] as const;

export type BillingPlanId = (typeof billingPlans)[number]['id'];
export type PaidPlanId = Exclude<BillingPlanId, 'free'>;

export function isPaidPlan(value: unknown): value is PaidPlanId {
  return value === 'pro' || value === 'studio';
}

export function getPlan(id: BillingPlanId) {
  return billingPlans.find(plan => plan.id === id)!;
}

/** Whether a video model of this price may be used on the plan. The database checks the same rule. */
export function isModelOnPlan(planId: BillingPlanId, modelCostUsd: number): boolean {
  const cap = getPlan(planId).maxModelCostUsd;
  return cap === null || modelCostUsd <= cap;
}

/** Cheapest enabled model (Kling) reserves $0.70 per video (private.generation_models). */
export const generationReserveUsd = 0.7;

export interface BillingStatus {
  plan: BillingPlanId;
  source: 'free' | 'stripe' | 'kaspi';
  periodEnd: string;
  budgetMicroUsd: number;
  usedMicroUsd: number;
  generationLimit: number | null;
  generationsUsed: number;
  subscriptionStatus: string | null;
  cancelAtPeriodEnd: boolean;
  pending: { id: string | null; reference: string; plan: PaidPlanId; amountKzt: number } | null;
}
