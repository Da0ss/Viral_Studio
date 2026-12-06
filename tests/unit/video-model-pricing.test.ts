import { describe, expect, it } from 'vitest';

import { generationReserveUsd } from '@/lib/billing-plans';
import { videoModels } from '@/lib/video-models';

// Expected DB reserve (USD) per priced model; the UI cost must equal it.
// ltx and minimax use the default reserve; kling and seedance have their own reserves
// from supabase/migrations/20261201090000_enable_kling_seedance.sql.
const expectedReserveUsd: Record<string, number> = {
  ltx: generationReserveUsd,
  minimax: generationReserveUsd,
  kling: 0.7, // 20261201090000_enable_kling_seedance.sql: cost_micro_usd = 700000
  seedance: 1.6, // 20261201090000_enable_kling_seedance.sql: cost_micro_usd = 1600000
};

describe('video model UI pricing', () => {
  it('shows the same reserved amount the database holds for every priced model', () => {
    const priced = videoModels.filter(model => model.priced);

    expect(priced.length).toBeGreaterThan(0);
    for (const model of priced) {
      const reserveUsd = expectedReserveUsd[model.id];
      expect(reserveUsd, `no expected DB reserve for priced model ${model.id}`).toBeDefined();
      expect(model.cost, model.id).toBe(`~$${reserveUsd.toFixed(2)}`);
    }
  });
});
