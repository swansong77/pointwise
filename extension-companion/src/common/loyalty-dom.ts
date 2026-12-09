/**
 * Selector-resilient rewards balance & multi-card DOM extraction shared by PointWise extensions.
 *
 * Pure parsing (`parseRewardsExtraction`) runs without browser globals for unit testing;
 * `pageRewardsExtractionScript` runs inside the tab via `chrome.scripting.executeScript`.
 */

export interface CardBalanceCandidate {
  cardName: string;
  last4?: string;
  balance: number;
  pendingBalance?: number;
  isSelectedCard?: boolean;
  rewardUnit?: 'points' | 'miles';
  rewardProgramLabel?: string;
  inferredProgramCode?: string;
}

export interface RawPageExtraction {
  text: string;
  switcherLabels?: string[];
  tileSnippets?: string[];
  selectedSwitcherLabel?: string | null;
}

export interface ParsedRewardsExtraction {
  text: string;
  cards: CardBalanceCandidate[];
  reportedTotal?: number;
  hasCardSwitcher: boolean;
  selectedCardLast4?: string;
  ecosystems?: string[];
}

const PROMO_RE = /\b(?:earn(?:ed|s)?|bonus|up to|get|offer|spend|welcome|refer(?:ral)?|limited time|transfer partners?|apr|annual fee|sign in|log in|forgot)\b/i;
const NOISE_CARD_NAME_RE = /^(?:total|combined|all|hi|hello|welcome|mr\.?|ms\.?|mrs\.?|account|balance|available|rewards|points|miles|summary|statement|payment|minimum due)$/i;
const SUMMARY_LABEL_RE =
  /(?:total\s+(?:available\s+)?(?:ultimate\s+rewards|thankyou|membership\s+rewards|points?|miles?)|combined\s+(?:balance|points?|miles?)|available\s+(?:ultimate\s+rewards|thankyou|membership\s+rewards|points?|miles?)|all\s+points?\s+available)\s*(?:balance)?\s*(?:is|:|-\s+)?\s*(?<![-$\u2212.\d,])(\d{1,3}(?:,\d{3})+|\d{1,9})(?![\d,]*\.\d)(?![\d,])\s*(?:pts|points?|miles?)?\b/i;
const SUMMARY_NUM_BEFORE_RE =
  /(?<![-$\u2212.\d,])(\d{1,3}(?:,\d{3})+|\d{1,9})(?![\d,]*\.\d)(?![\d,])\s*(?:total\s+)?(?:available\s+)?(?:ultimate\s+rewards®?|thankyou®?|membership\s+rewards®?)\s*(?:points?|pts|miles?)/i;

const REWARD_PROGRAM_PATTERNS: Array<{ re: RegExp; programCode: string; label: string; unit: 'points' | 'miles' }> = [
  { re: /\baadvantage®?\s*(?:miles?)?\b/i, programCode: 'AA_AADVANTAGE', label: 'AAdvantage Miles', unit: 'miles' },
  { re: /\bthank\s*you®?\s*(?:points?|pts|rewards)?\b/i, programCode: 'CITI_TYP', label: 'ThankYou Points', unit: 'points' },
  { re: /\bultimate\s+rewards®?\s*(?:points?|pts)?\b/i, programCode: 'CHASE_UR', label: 'Ultimate Rewards', unit: 'points' },
  { re: /\bmembership\s+rewards®?\s*(?:points?|pts)?\b/i, programCode: 'AMEX_MR', label: 'Membership Rewards', unit: 'points' },
  { re: /\bskymiles®?\b/i, programCode: 'DL_SKYMILES', label: 'Delta SkyMiles', unit: 'miles' },
  { re: /\bmileageplus®?\b/i, programCode: 'UA_MILEAGEPLUS', label: 'United MileagePlus', unit: 'miles' },
  { re: /\brapid\s+rewards®?\b/i, programCode: 'WN_RAPIDREWARDS', label: 'Rapid Rewards', unit: 'points' },
  { re: /\bmileage\s+plan®?|atmos®?\s+rewards/i, programCode: 'AS_MILEAGEPLAN', label: 'Alaska Mileage Plan', unit: 'miles' },
  { re: /\btrueblue®?\b/i, programCode: 'B6_TRUEBLUE', label: 'TrueBlue', unit: 'points' },
  { re: /\baeroplan®?\b/i, programCode: 'AC_AEROPLAN', label: 'Aeroplan', unit: 'points' },
  { re: /\bmarriott\s+bonvoy®?|\bbonvoy®?\s*(?:points?)?\b/i, programCode: 'MAR_BONVOY', label: 'Marriott Bonvoy', unit: 'points' },
  { re: /\bhilton\s+honors®?\b/i, programCode: 'HH_HONORS', label: 'Hilton Honors', unit: 'points' },
  { re: /\bworld\s+of\s+hyatt®?\b/i, programCode: 'WOH_HYATT', label: 'World of Hyatt', unit: 'points' },
  { re: /\bihg®?\s+one\s+rewards|\bihg\s+rewards/i, programCode: 'IHG_ONE', label: 'IHG One Rewards', unit: 'points' },
  { re: /\bcapital\s+one\s+miles\b/i, programCode: 'C1_MILES', label: 'Capital One Miles', unit: 'miles' },
  { re: /\bwells\s+fargo\s+rewards\b/i, programCode: 'WF_REWARDS', label: 'Wells Fargo Rewards', unit: 'points' },
  { re: /\bbilt\s+points\b/i, programCode: 'BILT_POINTS', label: 'Bilt Points', unit: 'points' },
];

export function inferProgramFromRewardText(text: string): { programCode?: string; label?: string; unit?: 'points' | 'miles' } {
  for (const p of REWARD_PROGRAM_PATTERNS) {
    if (p.re.test(text)) return { programCode: p.programCode, label: p.label, unit: p.unit };
  }
  if (/\bmiles?\b/i.test(text)) return { unit: 'miles' };
  if (/\b(?:pts|points?)\b/i.test(text)) return { unit: 'points' };
  return {};
}

function cleanExtractedCardName(rawName: string): string {
  return rawName
    .replace(/^(?:card|account|product|rewards?|selected|switch\s+to)\s*[:\-]\s*/i, '')
    .replace(/\s*[-–|•]\s*(?:thank\s*you|aadvantage|ultimate\s+rewards|membership\s+rewards).*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts card-level point candidates from structured tile/switcher snippets + flat text without hardcoding card names.
 * Classifies per-card reward program/unit, rejects dollar amounts ($123.45), non-card greetings/totals, and signed negative strings (-220,014).
 */
export function parseRewardsExtraction(raw: RawPageExtraction): ParsedRewardsExtraction {
  const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  const baseText = clean(raw.text || '');
  const snippets = [...new Set([...(raw.tileSnippets ?? []), ...(raw.switcherLabels ?? [])].map(clean).filter(Boolean))];
  const extraLines = snippets.filter((s) => !baseText.includes(s));
  const mergedText = [baseText, ...extraLines].filter(Boolean).join('\n').slice(0, 30_000);

  const cardsByKey = new Map<string, CardBalanceCandidate>();
  const selectedMatch = raw.selectedSwitcherLabel ? /(?:\.\.\.|••|••••|\*{2,}|x{2,}|ending\s+in\s*|#\s*)(\d{4,5})\b/i.exec(raw.selectedSwitcherLabel) : null;
  const selectedCardLast4 = selectedMatch?.[1];

  const extractFromBlock = (block: string) => {
    // Match card title + last-4 + unsigned point/mile balance with optional reward program suffix (e.g. "ThankYou Points", "AAdvantage Miles")
    const re =
      /([A-Za-z][A-Za-z0-9®™℠'&/\- ]{2,75}?)\s*(?:\(|,|\s)*(?:\.{3}|••|••••|\*{2,}|x{2,}|ending\s+in\s*|#\s*)(\d{4,5})\)?[^$\n]{0,90}?(?<![-$\u2212])(\d{1,3}(?:,\d{3})+|\d{1,9})(?!\.\d{2}\b)\s*((?:(?:aadvantage®?|thank\s*you®?|ultimate\s+rewards®?|membership\s+rewards®?|skymiles®?|mileageplus®?|rapid\s+rewards®?|trueblue®?|aeroplan®?|bonvoy®?|honors®?|capital\s+one|bilt|wells\s+fargo)\s*)?(?:pts|points?|miles?))\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block))) {
      const fragment = block.slice(Math.max(0, m.index - 24), m.index + m[0].length);
      if (PROMO_RE.test(fragment)) continue;
      const cardName = cleanExtractedCardName(m[1]);
      if (!cardName || cardName.length < 3 || NOISE_CARD_NAME_RE.test(cardName)) continue;
      const last4 = m[2];
      const balance = Number(m[3].replace(/,/g, ''));
      if (!Number.isFinite(balance) || balance < 0) continue;
      const rewardContext = `${m[0]} ${cardName}`;
      const inferred = inferProgramFromRewardText(rewardContext);
      const key = `${last4}:${cardName.toLowerCase()}`;
      if (!cardsByKey.has(key)) {
        cardsByKey.set(key, {
          cardName,
          last4,
          balance: Math.round(balance),
          ...(inferred.programCode ? { rewardUnit: inferred.unit, rewardProgramLabel: inferred.label, inferredProgramCode: inferred.programCode } : {}),
          ...(selectedCardLast4 === last4 ? { isSelectedCard: true } : {}),
        });
      }
    }
  };

  for (const s of snippets) extractFromBlock(s);
  extractFromBlock(mergedText);

  const cards = [...cardsByKey.values()];
  const ecosystems = [...new Set(cards.map((c) => c.inferredProgramCode).filter((x): x is string => Boolean(x)))];
  const cardLineRe = /(?:\.{3}|••|••••|\*{2,}|x{2,}|ending\s+in\s*|#\s*)\d{4,5}\b/i;

  let reportedTotal: number | undefined;
  for (const re of [SUMMARY_LABEL_RE, SUMMARY_NUM_BEFORE_RE]) {
    const m = re.exec(mergedText);
    if (m && !PROMO_RE.test(mergedText.slice(Math.max(0, m.index - 30), m.index))) {
      const lineStart = mergedText.lastIndexOf('\n', m.index) + 1;
      const lineEnd = mergedText.indexOf('\n', m.index);
      const line = mergedText.slice(lineStart, lineEnd === -1 ? mergedText.length : lineEnd);
      if (cardLineRe.test(line)) continue;
      // On mixed-ecosystem pages (e.g. Citi showing both ThankYou Points and AAdvantage Miles),
      // only accept an aggregate total if the label itself names a specific rewards program.
      const isSpecificLabel = Boolean(inferProgramFromRewardText(m[0]).programCode);
      if (ecosystems.length > 1 && !isSpecificLabel) continue;
      const n = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(n) && n >= 0) {
        reportedTotal = Math.round(n);
        break;
      }
    }
  }

  return {
    text: mergedText,
    cards,
    ...(reportedTotal !== undefined ? { reportedTotal } : {}),
    ...(ecosystems.length ? { ecosystems } : {}),
    hasCardSwitcher: (raw.switcherLabels?.length ?? 0) > 1,
    ...(selectedCardLast4 ? { selectedCardLast4 } : {}),
  };
}

/**
 * Self-contained DOM reader injected via `chrome.scripting.executeScript`.
 * Reads open shadow roots, `<select>` / `[role="listbox"]` card switchers, and card summary tiles
 * without hardcoding issuer selectors or stripping card switcher context.
 */
export function pageRewardsExtractionScript(): RawPageExtraction {
  const switcherLabels: string[] = [];
  const tileSnippets: string[] = [];
  let selectedSwitcherLabel: string | null = null;

  const collectFromRoot = (root: Document | ShadowRoot) => {
    root.querySelectorAll('select').forEach((sel) => {
      const s = sel as HTMLSelectElement;
      for (const opt of Array.from(s.options)) {
        const txt = (opt.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && /\d{4}/.test(txt)) {
          switcherLabels.push(txt);
          if (opt.selected) selectedSwitcherLabel = txt;
        }
      }
    });
    root.querySelectorAll('[role="option"], [role="combobox"], button[aria-haspopup]').forEach((el) => {
      const txt = ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length <= 160 && /\d{4}/.test(txt)) {
        switcherLabels.push(txt);
        if (el.getAttribute('aria-selected') === 'true' && !selectedSwitcherLabel) selectedSwitcherLabel = txt;
      }
    });
    root.querySelectorAll('[role="listitem"], [data-testid*="card" i], [class*="card" i], li, tr').forEach((el) => {
      const txt = ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length <= 240 && /\d{4}/.test(txt) && /(?:pts|points?|miles?)/i.test(txt)) {
        tileSnippets.push(txt);
      }
    });
    root.querySelectorAll('*').forEach((el) => {
      const sr = (el as HTMLElement).shadowRoot;
      if (sr) collectFromRoot(sr);
    });
  };

  collectFromRoot(document);

  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('script,style,noscript,input,textarea,[type=password],iframe').forEach((n) => n.remove());
  // Replace stripped <select> nodes with their selected/all option text so balances in switchers remain readable
  clone.querySelectorAll('select').forEach((sel) => {
    const opts = Array.from((sel as HTMLSelectElement).options)
      .map((o) => (o.textContent || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const span = document.createElement('span');
    span.textContent = opts.join(' | ');
    sel.replaceWith(span);
  });

  const text = clone.innerText || clone.textContent || '';
  return { text, switcherLabels, tileSnippets, selectedSwitcherLabel };
}
