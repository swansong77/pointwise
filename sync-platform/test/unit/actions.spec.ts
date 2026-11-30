import { DEFAULT_ACTION_CAPS, planActions } from '../../src/safety/actions';
import { seededRng } from '../../src/safety/dispatch';

const NOW = new Date('2026-11-29T12:00:00Z');
const h = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
const pend = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}`, approvedAt: h(1 + i), priority: i % 3 }));

describe('approved actions', () => {
  it('caps a run at 5 and a day at 10, highest priority first (older approval breaks ties), spaced 20–60 s', () => {
    const p = planActions(pend(8), 0, DEFAULT_ACTION_CAPS, NOW, seededRng(1), true);
    expect(p.now).toHaveLength(5);
    expect(p.later).toHaveLength(3);
    expect(p.now[0].delayMs).toBe(0);
    for (const x of p.now.slice(1)) {
      expect(x.delayMs).toBeGreaterThanOrEqual(20_000);
      expect(x.delayMs).toBeLessThan(60_000);
    }
    expect(p.now.map((x) => x.id)).toEqual(['a5', 'a2', 'a7', 'a4', 'a1']);
    expect(planActions(pend(8), 8, DEFAULT_ACTION_CAPS, NOW, seededRng(1), true).now).toHaveLength(2);
    expect(planActions(pend(8), 12, DEFAULT_ACTION_CAPS, NOW, seededRng(1), true).now).toHaveLength(0);
  });
  it('never acts on an approval older than 72 h, nor without the link permission', () => {
    const p = planActions([{ id: 'old', approvedAt: h(80), priority: 9 }, { id: 'new', approvedAt: h(2), priority: 1 }], 0, DEFAULT_ACTION_CAPS, NOW, seededRng(1), true);
    expect(p).toEqual({ now: [{ id: 'new', delayMs: 0 }], expired: ['old'], later: [] });
    expect(planActions(pend(2), 0, DEFAULT_ACTION_CAPS, NOW, seededRng(1), false)).toEqual({ now: [], expired: [], later: ['a1', 'a0'] });
  });
});
