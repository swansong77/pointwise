import { composeAnswer, StepResult } from '../../../src/domain/answer-compose';
import { Dictionaries, understand } from '../../../src/domain/query-understanding';
import { routeFor, travelersFor } from '../../../src/domain/search-router';

const NOW = new Date('2026-11-29T15:00:00Z');
const dict: Dictionaries = {
  merchants: [],
  cards: [],
  members: [
    { id: 'p1', nickname: 'Alex', relationship: 'SELF' },
    { id: 'p2', nickname: 'Riley', relationship: 'SPOUSE' },
  ],
  programs: [
    { id: 'pr1', name: 'Hilton Honors', kind: 'HOTEL' },
    { id: 'pr2', name: 'American Airlines AAdvantage', kind: 'AIRLINE' },
  ],
};
const u = (q: string) => understand(q, dict, NOW);
const route = (q: string) => routeFor(u(q));

const ACCOUNTS = [
  { member: 'Alex', programName: 'Hilton Honors', kind: 'HOTEL', isBankCurrency: false, balance: 250_000, unit: 'points', valueCents: 125_000 },
  { member: 'Riley', programName: 'Hilton Honors', kind: 'HOTEL', isBankCurrency: false, balance: 40_000, unit: 'points', valueCents: 20_000 },
  { member: 'Riley', programName: 'American Airlines AAdvantage', kind: 'AIRLINE', isBankCurrency: false, balance: 84_000, unit: 'miles', valueCents: 126_000 },
  { member: 'Alex', programName: 'Amex Membership Rewards', kind: 'OTHER', isBankCurrency: true, balance: 310_000, unit: 'points', valueCents: 620_000 },
];
const summaryStep = (): StepResult => ({ tool: 'get_loyalty_summary', label: 'Points', ok: true, summary: 'x', data: { accounts: ACCOUNTS } } as StepResult);
const answer = (q: string, steps: StepResult[]) => {
  const uu = u(q);
  return composeAnswer(uu, routeFor(uu), steps, NOW);
};

describe('loyalty tracker search', () => {
  it('which free nights expire in 90 days: certificates filtered by kind and window', () => {
    const r = route('Which free nights expire in 90 days?');
    expect(r.steps).toEqual([{ tool: 'get_certificates', label: 'Free night certificates expiring in the next 90 days', input: { category: 'FREE_NIGHT', withinDays: 90 } }]);
  });

  it('travel credits are a certificate kind', () => {
    expect(u('Show my travel credits').entities.certificateKind).toBe('TRAVEL_CREDIT');
    expect(route('Show my travel credits').steps[0]).toMatchObject({ tool: 'get_certificates', input: { category: 'TRAVEL_CREDIT' } });
  });

  it('which certificates should be used first: the certificate list, ordered by urgency', () => {
    expect(route('Which certificates should be used first?').steps[0]).toMatchObject({ tool: 'get_certificates' });
  });

  it('how many Hilton points do we have: the household total for that program', () => {
    const a = answer('How many Hilton points do we have?', [summaryStep()]);
    expect(a.sections[0].lines[0]).toBe('290,000 points across 2 accounts ($1,450).');
  });

  it('show all airline balances: airline accounts only, by program with each member', () => {
    expect(route('Show all airline balances').steps[0].tool).toBe('get_loyalty_summary');
    const a = answer('Show all airline balances', [summaryStep()]);
    expect(a.sections[0].lines).toEqual(['1 airline miles account across 1 member, worth about $1,260.', '• American Airlines AAdvantage: 84,000 miles — Riley 84,000']);
  });

  it('show all family loyalty accounts: every account, grouped by program', () => {
    const a = answer('Show all family loyalty accounts', [summaryStep()]);
    expect(a.sections[0].lines[0]).toBe('4 accounts across 2 members, worth about $8,910.');
    expect(a.sections[0].lines).toContain('• Hilton Honors: 290,000 points — Alex 250,000, Riley 40,000');
  });

  it('bank points and hotel points', () => {
    expect(answer('Show my bank points', [summaryStep()]).sections[0].lines[1]).toBe('• Amex Membership Rewards: 310,000 points — Alex 310,000');
    expect(answer('Show all hotel balances', [summaryStep()]).sections[0].lines[0]).toBe('2 hotel points accounts across 2 members, worth about $1,450.');
    expect(answer('Show all hotel balances', [{ ...summaryStep(), data: { accounts: [] } } as StepResult]).sections[0].lines).toEqual(['No hotel points recorded yet.']);
  });

  it('a family trip to Hawaii runs the redemption planner', () => {
    const r = route('Family trip to Hawaii for 5 nights');
    expect(r.steps[0]).toEqual({ tool: 'plan_redemption', label: 'Redemption plan', input: { destination: 'Hawaii', nights: 5, travelers: 4 } });
    expect(r.title).toBe('Trip to Hawaii');
    expect(route('Use our points to redeem a trip to Maui').steps[0]).toMatchObject({ tool: 'plan_redemption', input: { destination: 'Maui', travelers: 2 } });
    // a flight question still goes to the award planner
    expect(route('Flight to Hawaii next month').steps[0].tool).toBe('plan_award_trip');
  });

  it('counts travellers from the question', () => {
    expect(travelersFor('family trip', 0)).toBe(4);
    expect(travelersFor('a trip with the kids', 0)).toBe(4);
    expect(travelersFor('just me', 0)).toBe(1);
    expect(travelersFor('a trip', 0)).toBe(2);
    expect(travelersFor('family trip', 3)).toBe(3);
  });
});
