import { describe, expect, it } from 'vitest';

import { generationReserveUsd } from '@/lib/billing-plans';
import { videoModels } from '@/lib/video-models';

describe('video model UI pricing', () => {
  it('shows the same reserved amount the database holds for every priced model', () => {
    const expected = `~$${generationReserveUsd.toFixed(2)}`;
    const priced = videoModels.filter(model => model.priced);

    expect(priced.length).toBeGreaterThan(0);
    for (const model of priced) {
      expect(model.cost, model.id).toBe(expected);
    }
  });
});
