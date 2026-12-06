// Client-safe plan catalogue for the pricing page and Stripe Checkout.
// The authoritative budget, generation limit and KZT price live in private.billing_plans;
// keep these numbers in step with migration 20261205120000 (tests/unit/billing-plans.test.ts).
export const billingPlans = [
  { id: 'free', priceUsd: 0, priceKzt: 0, budgetUsd: 1, generationLimit: 3 },
  { id: 'pro', priceUsd: 10, priceKzt: 5000, budgetUsd: 5, generationLimit: null },
  { id: 'studio', priceUsd: 20, priceKzt: 10000, budgetUsd: 10, generationLimit: null },
] as const;

export type BillingPlanId = (typeof billingPlans)[number]['id'];
export type PaidPlanId = Exclude<BillingPlanId, 'free'>;

export const paidPlanIds = ['pro', 'studio'] as const satisfies readonly PaidPlanId[];

export function isPaidPlan(value: unknown): value is PaidPlanId {
  return value === 'pro' || value === 'studio';
}

export function getPlan(id: BillingPlanId) {
  return billingPlans.find(plan => plan.id === id)!;
}

/** Cheapest enabled model reserves $0.05 per video, so this is the upper bound of videos per budget. */
export const generationReserveUsd = 0.05;
export function approxGenerations(budgetUsd: number) {
  return Math.floor(budgetUsd / generationReserveUsd);
}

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
  pending: { reference: string; plan: PaidPlanId; amountKzt: number } | null;
}
