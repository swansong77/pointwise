import { existsSync } from 'fs';
import { join } from 'path';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const commonPath = join(__dirname, '../../../../extension-common/src');
const compPath = join(__dirname, '../../../../extension-companion/src');
const present = existsSync(join(commonPath, 'loyalty-dom.ts')) && existsSync(join(compPath, 'view-model.ts'));
const maybe = present ? describe : describe.skip;

maybe('OPP-CHASE-UR-001: extension multi-card extraction & dual site detection', () => {
  const domMod: any = present ? require(join(commonPath, 'loyalty-dom')) : {};
  const vmMod: any = present ? require(join(compPath, 'view-model')) : {};
  const { PROGRAMS = [] } = present ? require(join(compPath, 'programs.generated')) : {};
  const { ISSUERS = [] } = present ? require(join(compPath, 'issuers.generated')) : {};
  const { MERCHANTS = [] } = present ? require(join(compPath, 'merchants.generated')) : {};

  it('extracts all Chase card balances from switcher + tiles and ignores negative/dollar numbers', () => {
    const ext = domMod.parseRewardsExtraction({
      text: [
        'Current statement balance: $2,450.00',
        'Adjustment points -220,014',
        'Total available points: 221,014',
        'Earn 60,000 bonus points after you spend $4,000',
      ].join('\n'),
      switcherLabels: [
        'Chase Sapphire Reserve (...1369) 120,540 pts',
        'Chase Freedom (...5923) 18,102 pts',
        'Chase Freedom (...3812) 12,338 pts',
        'Ink Business Unlimited (...0573) 50,214 pts',
        'Ink Business Preferred (...0748) 19,820 pts',
      ],
      selectedSwitcherLabel: 'Chase Sapphire Reserve (...1369) 120,540 pts',
    });

    expect(ext.hasCardSwitcher).toBe(true);
    expect(ext.selectedCardLast4).toBe('1369');
    expect(ext.reportedTotal).toBe(221014);
    expect(ext.cards).toEqual([
      { cardName: 'Chase Sapphire Reserve', last4: '1369', balance: 120540, isSelectedCard: true },
      { cardName: 'Chase Freedom', last4: '5923', balance: 18102 },
      { cardName: 'Chase Freedom', last4: '3812', balance: 12338 },
      { cardName: 'Ink Business Unlimited', last4: '0573', balance: 50214 },
      { cardName: 'Ink Business Preferred', last4: '0748', balance: 19820 },
    ]);
  });

  it('detectSiteContext surfaces loyalty program alongside issuer on Chase, Citi, Amex, Capital One, WF, and Bilt', () => {
    const cases: Array<[string, string, boolean]> = [
      ['https://ultimaterewardspoints.chase.com/home', 'CHASE_UR', true],
      ['https://secure.chase.com/web/auth/dashboard', 'CHASE_UR', false],
      ['https://online.citi.com/US/ag/rewards-summary', 'CITI_TYP', true],
      ['https://global.americanexpress.com/rewards', 'AMEX_MR', true],
      ['https://myaccounts.capitalone.com/rewards', 'C1_MILES', true],
      ['https://www.wellsfargorewards.com/account', 'WF_REWARDS', true],
      ['https://www.bilt.com/account/points', 'BILT_POINTS', true],
    ];
    for (const [url, expectedProg, expectedPrefer] of cases) {
      const ctx = vmMod.detectSiteContext(url, ISSUERS, PROGRAMS, MERCHANTS, []);
      if (ctx.kind === 'issuer') {
        expect(ctx.program?.code).toBe(expectedProg);
        expect(Boolean(ctx.preferLoyalty)).toBe(expectedPrefer);
      } else {
        expect(ctx.kind).toBe('program');
        expect(ctx.program.code).toBe(expectedProg);
      }
    }
  });
});
