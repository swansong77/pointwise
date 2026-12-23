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
  providerAccountId?: string;
  accountHolderName?: string;
}

export interface RawPageExtraction {
  text: string;
  switcherLabels?: string[];
  switcherAccountIds?: Record<string, string>;
  tileSnippets?: string[];
  selectedSwitcherLabel?: string | null;
  holderNames?: string[];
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
const SUMMARY_HEADER_WORD_RE = /^\s*(?:total|available|rewards?|thank\s*you|ultimate|membership|aadvantage)/i;
const NOISE_CARD_NAME_RE = /^(?:total|combined|all|hi|hello|welcome|mr\.?|ms\.?|mrs\.?|account|balance|available|rewards|points|miles|summary|statement|payment|minimum due|activity|transactions?|recent activity)$/i;
const MERCHANT_RE = /\b(?:wal[-\s]?mart|sam'?s\s*club|costco|amazon(?:\.com)?|amzn|target|shell|exxon|chevron|mobil|sunoco|bp|starbucks|dunkin|mcdonald'?s|chipotle|home\s*depot|lowe'?s|best\s*buy|whole\s*foods|trader\s*joe'?s|kroger|publix|safeway|albertsons|cvs|walgreens|rite\s*aid|uber(?:\s*eats)?|lyft|doordash|grubhub|instacart|netflix|spotify|hulu|disney\+?|apple\.com|google\s*\*|paypal\s*\*|sq\s*\*|tst\*|pos\s+|ach\s+|purchase|merchant|earning\s+on)\b/i;
const CARD_KEYWORD_RE = /\b(?:card|visa|mastercard|amex|american\s+express|chase|sapphire|freedom|ink|citi|strata|diamond|simplicity|costco\s+anywhere|custom\s+cash|double\s+cash|thankyou|aadvantage|capital\s+one|venture|quicksilver|savor|spark|wells\s+fargo|autograph|active\s+cash|reflect|attune|bilt|bank\s+of\s+america|customized\s+cash|unlimited\s+cash|premium\s+rewards|us\s+bank|altitude|discover|reserve|preferred|unlimited|flex|select|platinum|elite|premier|business|world|explorer|quest|united|delta|skymiles|bonvoy|honors|hyatt|ihg|one\s+rewards|southwest|alaska|jetblue|aeroplan)\b/i;
/** Page wording around a purchase in an activity list; screen-reader text is often glued to the merchant ("detailsWAL-MART"). */
const ACTIVITY_COPY_RE = /\b(?:show|hide|view|see)\s+(?:more|less|all)\b|transaction\s+details|(?:recent|points?)\s+(?:points?\s+)?activity/i;

/** Places that share a brand with a card: "DELTA AIR LINES" and "HYATT REGENCY" are purchases, "Delta SkyMiles Gold Card" is not. */
const PLACE_RE = /\b(?:air|air\s?lines?|airways|hotels?|resorts?|inn|suites?|regency|place|rentals?|market|stores?|pharmacy|restaurant|grill|cafe|coffee|pizza|foods?|gas|fuel|parking|online|\.com)\b/i;
const CARD_WORD_RE = /\b(?:card|visa|mastercard|amex|american\s+express|aadvantage|aviator|skymiles|mileageplus|aeroplan|bonvoy|honors|signature|infinite)\b/i;

/** The name without a card picker's own label, and with glued words apart. */
function tidyCardLabel(raw: string): string {
  return raw
    .replace(/([a-z])([A-Z]{2,})/g, '$1 $2')
    .replace(/^\s*(?:choose|select|switch)\s+(?:an?\s+|your\s+)?(?:account|card)s?\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}
const TX_ROW_CUE_RE = /(?:\$\s*\d[\d,]*\.\d{2}|\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])(?:\/\d{2,4})?\b|\+\s*\d[\d,]*\s*(?:pts|points?|miles?)\b)/i;
const SUMMARY_LABEL_RE =
  /(?:total\s+(?:available\s+)?(?:ultimate\s+rewards|thankyou|membership\s+rewards|points?|miles?)|combined\s+(?:balance|points?|miles?)|available\s+(?:ultimate\s+rewards|thankyou|membership\s+rewards|points?|miles?)|all\s+points?\s+available)\s*(?:balance)?\s*(?:is|:|-\s+)?\s*(?<![-$\u2212.\d,])(\d{1,3}(?:,\d{3})+|\d{1,9})(?![\d,]*\.\d)(?![\d,])\s*(?:pts|points?|miles?)?\b/gi;
const SUMMARY_NUM_BEFORE_RE =
  /(?<![-$\u2212.\d,])(\d{1,3}(?:,\d{3})+|\d{1,9})(?![\d,]*\.\d)(?![\d,])\s*(?:total\s+)?(?:available\s+)?(?:ultimate\s+rewards®?|thankyou®?|membership\s+rewards®?)\s*(?:points?|pts|miles?)/gi;

export interface ExtractionDiagnostics {
  detectedRewardsPage: boolean;
  cardsDiscovered: number;
  programsDiscovered: string[];
  programSummary: Array<{ programCode: string; label: string; count: number; total: number; unit: 'points' | 'miles' }>;
  status: 'READY' | 'SELECTOR_MISMATCH' | 'NOT_REWARDS_PAGE';
  summaryText: string;
  debugLines: string[];
}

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

function cleanExtractedCardName(rawName: string): { cardName: string; accountHolderName?: string } {
  let s = tidyCardLabel(rawName)
    .replace(/^(?:card|account|product|rewards?|selected|switch\s+to)\s*[:\-]\s*/i, '')
    .replace(/\s*[-–|•]\s*(?:thank\s*you|aadvantage|ultimate\s+rewards|membership\s+rewards).*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  let accountHolderName: string | undefined;
  // Separate "HYUN JANG | Chase Freedom Unlimited" or "Jieun Park - Chase Sapphire Reserve" prefixes
  const pipeMatch = /^([A-Za-z][A-Za-z .'-]{1,40}?)\s*[|–]\s*([A-Za-z].{3,})$/.exec(s);
  if (pipeMatch && CARD_KEYWORD_RE.test(pipeMatch[2]) && !CARD_KEYWORD_RE.test(pipeMatch[1])) {
    accountHolderName = pipeMatch[1].trim();
    s = pipeMatch[2].trim();
  }
  return { cardName: s, ...(accountHolderName ? { accountHolderName } : {}) };
}

function isValidExtractedCardName(cardName: string, fragment: string, holderNames: string[] = []): boolean {
  if (!cardName || cardName.length < 3 || NOISE_CARD_NAME_RE.test(cardName) || ACTIVITY_COPY_RE.test(cardName)) return false;
  if (PLACE_RE.test(cardName) && !CARD_WORD_RE.test(cardName)) return false;
  const hasCardKeyword = CARD_KEYWORD_RE.test(cardName);
  if (MERCHANT_RE.test(cardName) && !/costco\s+anywhere|amazon\s+prime\s+(?:visa|rewards|store)|target\s+circle\s+card|walmart\s+(?:rewards|onepay)/i.test(cardName)) {
    return false;
  }
  if (TX_ROW_CUE_RE.test(fragment) && !hasCardKeyword) return false;
  if (!hasCardKeyword) {
    const norm = cardName.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
    const holders = new Set<string>();
    for (const h of holderNames) {
      const clean = (h || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      holders.add(clean);
      for (const p of clean.split(' ')) {
        if (p.length >= 3) holders.add(p);
      }
    }
    if (holders.has(norm)) return false;
    if (norm.split(' ').filter(Boolean).length <= 1) return false;
  }
  return true;
}

/**
 * Extracts card-level point candidates from structured tile/switcher snippets + flat text without hardcoding card names.
 * Classifies per-card reward program/unit, rejects merchant/transaction/holder names, dollar amounts ($123.45), and negative strings (-220,014).
 */
export function parseRewardsExtraction(raw: RawPageExtraction): ParsedRewardsExtraction {
  const clean = (s: string) => s.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
  const baseText = clean(raw.text || '');
  const switcherList = [...new Set((raw.switcherLabels ?? []).map(clean).filter(Boolean))];
  const snippets = [...new Set([...switcherList, ...(raw.tileSnippets ?? [])].map(clean).filter(Boolean))];
  const extraLines = snippets.filter((s) => !baseText.includes(s));
  const mergedText = [baseText, ...extraLines].filter(Boolean).join('\n').slice(0, 30_000);

  // Also detect page greetings ("Hi, Hyun" / "Welcome, Hyun Jang") so holder surname cannot masquerade as a card name
  const greetingMatch = /\b(?:hi|hello|welcome)\s*,?\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\b/.exec(baseText);
  const holderNames = [...(raw.holderNames ?? []), ...(greetingMatch ? [greetingMatch[1]] : [])];

  const cardsByLast4 = new Map<string, { cand: CardBalanceCandidate; priority: number }>();
  const selectedMatch = raw.selectedSwitcherLabel ? /(?:\.\.\.|••|••••|\*{2,}|x{2,}|ending\s+in\s*|#\s*)(\d{4,5})\b/i.exec(raw.selectedSwitcherLabel) : null;
  const selectedCardLast4 = selectedMatch?.[1];
  const switcherAccounts = raw.switcherAccountIds ?? {};

  const extractFromBlock = (block: string, basePriority: number) => {
    const cleanedBlock = clean(block);
    const blockAccountId = switcherAccounts[cleanedBlock] || switcherAccounts[block];
    const hasCitiContext = /\bthank\s*you®?\b|\bciti(?:bank)?\b/i.test(`${block}\n${mergedText}`) && !/\bcapital\s+one\b|\bventure\b|\bspark\b/i.test(`${block}\n${mergedText}`);
    const hasAaContextInPage = /\baadvantage®?\b|\bamerican\s+airlines\b/i.test(block);

    const resolveHeaderCardName = (matchIndex: number, last4: string, explicitPrefix?: string): string => {
      if (explicitPrefix) {
        const cleaned = cleanExtractedCardName(explicitPrefix).cardName;
        if (CARD_KEYWORD_RE.test(cleaned) && !PROMO_RE.test(cleaned) && isValidExtractedCardName(cleaned, cleaned, holderNames)) {
          return cleaned;
        }
      }
      const before = block.slice(Math.max(0, matchIndex - 140), matchIndex);
      const prevLines = before.split('\n').map((l) => l.trim()).filter(Boolean);
      const prevLine = prevLines[prevLines.length - 1];
      if (prevLine && prevLine.length <= 65 && !/\d/.test(prevLine) && !PROMO_RE.test(prevLine) && CARD_KEYWORD_RE.test(prevLine)) {
        const cleaned = cleanExtractedCardName(prevLine).cardName;
        if (isValidExtractedCardName(cleaned, prevLine, holderNames)) return cleaned;
      }
      return `Card ••${last4}`;
    };

    const isLinePromoNoise = (matchIndex: number, matchText: string): boolean => {
      const lineStart = block.lastIndexOf('\n', matchIndex) + 1;
      const sameLinePrefix = block.slice(lineStart, matchIndex);
      // Only treat same-line promo copy or promo text inside the match (excluding summary headers) as noise;
      // never reject a real card summary because "Offers" / "Welcome" appeared on a separate widget line above it.
      if (PROMO_RE.test(sameLinePrefix)) return true;
      return PROMO_RE.test(matchText) && !SUMMARY_HEADER_WORD_RE.test(matchText);
    };

    const upsertCandidate = (cand: CardBalanceCandidate, priority: number) => {
      const prev = cardsByLast4.get(cand.last4!);
      if (!prev || priority > prev.priority) {
        cardsByLast4.set(cand.last4!, { priority, cand });
      }
    };

    // 1. Inline card title + last-4 + unsigned point/mile balance with optional reward program suffix
    const re =
      /([A-Za-z][A-Za-z0-9®™℠'&/|.\- ]{2,80}?)\s*(?:\(|,|\s)*(?:\.{3}|••|••••|\*{2,}|x{2,}|ending\s+in\s*|#\s*)(\d{4,5})\)?[^$\n]{0,90}?(?<![-$\u2212])(\d{1,3}(?:,\d{3})+|\d{1,9})(?!\.\d{2}\b|\s*[xX%])\s*((?:(?:aadvantage®?|thank\s*you®?|ultimate\s+rewards®?|membership\s+rewards®?|skymiles®?|mileageplus®?|rapid\s+rewards®?|trueblue®?|aeroplan®?|bonvoy®?|honors®?|capital\s+one|bilt|wells\s+fargo)\s*)?(?:pts|points?|miles?))\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block))) {
      const lineStart = block.lastIndexOf('\n', m.index) + 1;
      const fragment = block.slice(lineStart, m.index + m[0].length);
      if (PROMO_RE.test(fragment)) continue;
      const { cardName, accountHolderName } = cleanExtractedCardName(m[1]);
      if (!isValidExtractedCardName(cardName, fragment, holderNames)) continue;
      // outside a card picker, a name without any card word is a shop no list knows
      if (basePriority < 30 && !CARD_KEYWORD_RE.test(cardName)) continue;
      const last4 = m[2];
      const balance = Number(m[3].replace(/,/g, ''));
      if (!Number.isFinite(balance) || balance < 0) continue;
      const rewardContext = `${m[0]} ${cardName}`;
      const inferred = inferProgramFromRewardText(rewardContext);
      const priority = basePriority + (CARD_KEYWORD_RE.test(cardName) ? 10 : 0);
      upsertCandidate(
        {
          cardName,
          last4,
          balance: Math.round(balance),
          ...(blockAccountId ? { providerAccountId: blockAccountId } : {}),
          ...(accountHolderName ? { accountHolderName } : {}),
          ...(inferred.programCode ? { rewardUnit: inferred.unit, rewardProgramLabel: inferred.label, inferredProgramCode: inferred.programCode } : {}),
          ...(selectedCardLast4 === last4 ? { isSelectedCard: true } : {}),
        },
        priority,
      );
    }

    // 2. Multiline / header-first Citi & portal widgets:
    //    "Total ThankYou® Points\nfor card ending in 8976\n\n1,947"
    //    "Total Available Miles\nfor card ending in 7004\n\n123,575"
    const headerCardRe =
      /([^\n]{0,90}?(?:thank\s*you®?|ultimate\s+rewards®?|membership\s+rewards®?|aadvantage®?|capital\s+one|wells\s+fargo|bilt|total\s+available|available|rewards?)[A-Za-z®™℠\s]{0,30}?\b(?:points?|pts|miles?|rewards?))\s*(?:\n|\s)+(?:for\s+)?(?:card|account)\s+(?:ending\s+in|ending|••••|••|\*{2,}|x{2,}|\.{3}|-)\s*(\d{4,5})\b(?:[\s\n:–\-•]*(?:available|balance|points?|pts|miles?|rewards?))?[\s\n:–\-•]{1,28}(?<![-$\u2212.])(\d{1,3}(?:,\d{3})+|\d{1,9})(?!\.\d{2}\b|\s*[xX%])/gi;
    while ((m = headerCardRe.exec(block))) {
      if (isLinePromoNoise(m.index, m[0])) continue;
      const last4 = m[2];
      const balance = Number(m[3].replace(/,/g, ''));
      if (!Number.isFinite(balance) || balance < 0) continue;
      const cardName = resolveHeaderCardName(m.index, last4);
      const inferred = inferProgramFromRewardText(`${m[1]} ${cardName}`);
      const inferredCode = inferred.programCode ?? (inferred.unit === 'miles' && (hasAaContextInPage || hasCitiContext) ? 'AA_AADVANTAGE' : undefined);
      const inferredLabel = inferred.label ?? (inferredCode === 'AA_AADVANTAGE' ? 'AAdvantage Miles' : undefined);
      const rewardUnit = inferred.unit ?? (inferredCode === 'AA_AADVANTAGE' ? 'miles' : undefined);
      const priority = basePriority + (cardName !== `Card ••${last4}` ? 5 : 0);
      upsertCandidate(
        {
          cardName,
          last4,
          balance: Math.round(balance),
          ...(blockAccountId ? { providerAccountId: blockAccountId } : {}),
          ...(inferredCode
            ? { rewardUnit, rewardProgramLabel: inferredLabel, inferredProgramCode: inferredCode }
            : rewardUnit
              ? { rewardUnit }
              : {}),
          ...(selectedCardLast4 === last4 ? { isSelectedCard: true } : {}),
        },
        priority,
      );
    }

    // 3. Ending-first stacked blocks inside tiles:
    //    "Citi Strata Premier ••6607\nTotal ThankYou Points\n25,136"
    //    "for card ending in 7004\nTotal Available Miles\n123,575"
    const endingFirstRe =
      /(?:([A-Za-z][A-Za-z0-9®™℠'&/|.\- ]{2,70}?)[ \t]+)?(?:for\s+)?(?:card\s+)?(?:ending\s+in|••••|••|\*{2,}|x{2,}|\.{3})\s*(\d{4,5})\b[^\n]{0,30}\n\s*([^\n]{0,80}?(?:thank\s*you®?|ultimate\s+rewards®?|membership\s+rewards®?|aadvantage®?|total\s+available|available\s+(?:points?|miles?)|rewards?\s+balance)[^\n]{0,30}?)\s*(?:[\s\n:–\-•]*(?:available|balance))?[\s\n:–\-]{1,28}(?<![-$\u2212.])(\d{1,3}(?:,\d{3})+|\d{1,9})(?!\.\d{2}\b|\s*[xX%])/gi;
    while ((m = endingFirstRe.exec(block))) {
      if (isLinePromoNoise(m.index, m[0])) continue;
      const last4 = m[2];
      const balance = Number(m[4].replace(/,/g, ''));
      if (!Number.isFinite(balance) || balance < 0) continue;
      const cardName = resolveHeaderCardName(m.index, last4, m[1]);
      const inferred = inferProgramFromRewardText(`${m[3]} ${cardName}`);
      const inferredCode = inferred.programCode ?? (inferred.unit === 'miles' && (hasAaContextInPage || hasCitiContext) ? 'AA_AADVANTAGE' : undefined);
      const inferredLabel = inferred.label ?? (inferredCode === 'AA_AADVANTAGE' ? 'AAdvantage Miles' : undefined);
      const rewardUnit = inferred.unit ?? (inferredCode === 'AA_AADVANTAGE' ? 'miles' : undefined);
      const priority = basePriority + (cardName !== `Card ••${last4}` ? 5 : 0);
      upsertCandidate(
        {
          cardName,
          last4,
          balance: Math.round(balance),
          ...(blockAccountId ? { providerAccountId: blockAccountId } : {}),
          ...(inferredCode
            ? { rewardUnit, rewardProgramLabel: inferredLabel, inferredProgramCode: inferredCode }
            : rewardUnit
              ? { rewardUnit }
              : {}),
          ...(selectedCardLast4 === last4 ? { isSelectedCard: true } : {}),
        },
        priority,
      );
    }
  };

  for (const s of switcherList) extractFromBlock(s, 30);
  for (const s of raw.tileSnippets ?? []) extractFromBlock(clean(s), 20);
  extractFromBlock(mergedText, 10);

  const cards = [...cardsByLast4.values()].map((x) => x.cand);
  const ecosystems = [...new Set(cards.map((c) => c.inferredProgramCode).filter((x): x is string => Boolean(x)))];
  const cardLineRe = /(?:\.{3}|••|••••|\*{2,}|x{2,}|ending\s+in\s*|#\s*)\d{4,5}\b/i;

  let reportedTotal: number | undefined;
  for (const re of [SUMMARY_LABEL_RE, SUMMARY_NUM_BEFORE_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(mergedText))) {
      const lineStart = mergedText.lastIndexOf('\n', m.index) + 1;
      const lineEnd = mergedText.indexOf('\n', m.index);
      const line = mergedText.slice(lineStart, lineEnd === -1 ? mergedText.length : lineEnd);
      const sameLineBefore = mergedText.slice(lineStart, m.index);
      if (PROMO_RE.test(sameLineBefore)) continue;
      const near = mergedText.slice(m.index, Math.min(mergedText.length, m.index + m[0].length + 60));
      if (cardLineRe.test(line) || /\bfor\s+(?:card|account)\s+ending\s+in\s*\d{4}/i.test(near)) continue;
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
    if (reportedTotal !== undefined) break;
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
 * Produces user-facing diagnostic details explaining what rewards programs and card balances
 * were detected in the DOM, or whether a rewards page failed selector/pattern extraction.
 */
export function analyzeRewardsExtraction(ext: ParsedRewardsExtraction, fallbackProgramCode?: string): ExtractionDiagnostics {
  const byProg = new Map<string, { label: string; count: number; total: number; unit: 'points' | 'miles' }>();
  for (const c of ext.cards) {
    const code = c.inferredProgramCode || (c.rewardUnit === 'miles' && fallbackProgramCode === 'CITI_TYP' ? 'AA_AADVANTAGE' : fallbackProgramCode || 'UNKNOWN');
    const unit: 'points' | 'miles' = c.rewardUnit ?? (code === 'AA_AADVANTAGE' || code === 'C1_MILES' ? 'miles' : 'points');
    const label =
      c.rewardProgramLabel ||
      (code === 'CITI_TYP'
        ? 'ThankYou'
        : code === 'AA_AADVANTAGE'
          ? 'AAdvantage'
          : code === 'CHASE_UR'
            ? 'Ultimate Rewards'
            : code === 'AMEX_MR'
              ? 'Membership Rewards'
              : code);
    const cur = byProg.get(code) ?? { label, count: 0, total: 0, unit };
    cur.count += 1;
    cur.total += c.balance;
    byProg.set(code, cur);
  }
  const programSummary = [...byProg.entries()].map(([programCode, v]) => ({ programCode, ...v }));
  const detectedRewardsPage =
    ext.cards.length > 0 ||
    ext.reportedTotal !== undefined ||
    /\b(?:thank\s*you|aadvantage|ultimate\s+rewards|membership\s+rewards|available\s+(?:points?|miles?)|rewards?\s+(?:summary|balance)|for\s+card\s+ending\s+in)\b/i.test(ext.text);

  if (ext.cards.length > 0) {
    const parts = programSummary.map((p) => {
      const short = p.label.replace(/\s+(?:Points|Miles)$/i, '');
      return `${p.count} ${short} balance${p.count === 1 ? '' : 's'}`;
    });
    return {
      detectedRewardsPage: true,
      cardsDiscovered: ext.cards.length,
      programsDiscovered: programSummary.map((p) => p.programCode),
      programSummary,
      status: 'READY',
      summaryText: `Detected: ${parts.join(', ')}. Ready to capture.`,
      debugLines: [
        `Cards discovered: ${ext.cards.length} (${ext.cards.map((c) => `${c.cardName}${c.last4 ? ` ••${c.last4}` : ''}: ${c.balance.toLocaleString('en-US')}`).join('; ')})`,
        `Reward programs: ${programSummary.map((p) => `${p.programCode} (${p.total.toLocaleString('en-US')} ${p.unit})`).join(', ')}`,
      ],
    };
  }
  if (ext.reportedTotal !== undefined) {
    return {
      detectedRewardsPage: true,
      cardsDiscovered: 0,
      programsDiscovered: fallbackProgramCode ? [fallbackProgramCode] : [],
      programSummary: [],
      status: 'READY',
      summaryText: `Detected program balance (${ext.reportedTotal.toLocaleString('en-US')}). Ready to capture.`,
      debugLines: [`Program balance detected: ${ext.reportedTotal.toLocaleString('en-US')}`],
    };
  }
  if (detectedRewardsPage) {
    return {
      detectedRewardsPage: true,
      cardsDiscovered: 0,
      programsDiscovered: [],
      programSummary: [],
      status: 'SELECTOR_MISMATCH',
      summaryText: 'Detected rewards page. Balance extraction failed. Possible selector mismatch.',
      debugLines: ['Detected rewards keywords in DOM, but 0 card or total balances matched extraction patterns.'],
    };
  }
  return {
    detectedRewardsPage: false,
    cardsDiscovered: 0,
    programsDiscovered: [],
    programSummary: [],
    status: 'NOT_REWARDS_PAGE',
    summaryText: 'Open the page that shows your rewards balance and cards, then click Capture.',
    debugLines: ['No rewards keywords or card balances found in the current DOM.'],
  };
}

/**
 * Self-contained DOM reader injected via `chrome.scripting.executeScript`.
 * Uses a layout-aware recursive walker across live DOM, open shadow roots, `<slot>` nodes, and closed accordions
 * (preventing detached-clone innerText concatenation like "89761,947"), without hardcoding card names.
 */
export function pageRewardsExtractionScript(): RawPageExtraction {
  const switcherLabels: string[] = [];
  const switcherAccountIds: Record<string, string> = {};
  const tileSnippets: string[] = [];
  let selectedSwitcherLabel: string | null = null;

  const isActivityContainer = (el: Element): boolean =>
    Boolean(
      el.closest(
        'table, tbody, thead, [role="table"], [role="grid"], [aria-label*="activity" i], [aria-label*="transaction" i], [aria-label*="history" i], [class*="activity" i], [class*="transaction" i], [class*="history" i], [data-testid*="activity" i], [data-testid*="transaction" i], [data-testid*="history" i]',
      ),
    );

  const collectFromRoot = (root: Document | ShadowRoot) => {
    root.querySelectorAll('select').forEach((sel) => {
      if (isActivityContainer(sel)) return;
      const s = sel as HTMLSelectElement;
      for (const opt of Array.from(s.options)) {
        const txt = (opt.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && /\d{4}/.test(txt)) {
          switcherLabels.push(txt);
          const rawId = opt.getAttribute('data-account-id') || opt.getAttribute('data-card-id') || opt.value;
          if (rawId && rawId.trim() && rawId.trim() !== txt && rawId.length <= 80 && !/\s/.test(rawId)) {
            switcherAccountIds[txt] = rawId.trim();
          }
          if (opt.selected) selectedSwitcherLabel = txt;
        }
      }
    });
    root.querySelectorAll('[role="option"], [role="combobox"], [role="tab"], button[aria-haspopup]').forEach((el) => {
      if (isActivityContainer(el)) return;
      const txt = ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length <= 180 && /\d{4}/.test(txt)) {
        switcherLabels.push(txt);
        const rawId = el.getAttribute('data-account-id') || el.getAttribute('data-card-id') || el.getAttribute('data-value');
        if (rawId && rawId.trim() && rawId.trim() !== txt && rawId.length <= 80 && !/\s/.test(rawId)) {
          switcherAccountIds[txt] = rawId.trim();
        }
        if (el.getAttribute('aria-selected') === 'true' && !selectedSwitcherLabel) selectedSwitcherLabel = txt;
      }
    });
    // Exclude transaction/activity tables; capture modern portal/Citi reward summary tiles preserving element block structure
    root
      .querySelectorAll(
        '[role="listitem"], [role="region"], [role="tabpanel"], [data-testid*="card" i], [data-testid*="thankyou" i], [data-testid*="reward" i], [data-testid*="mile" i], [data-testid*="balance" i], [class*="card" i], [class*="thankyou" i], [class*="rewards" i], [class*="miles" i], [class*="balance" i], [class*="summary" i], [class*="account" i], li, section, article',
      )
      .forEach((el) => {
        if (isActivityContainer(el)) return;
        const rawTxt = (el as HTMLElement).innerText || el.textContent || '';
        const normTxt = rawTxt.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
        if (normTxt && normTxt.length <= 420 && /\d{4}/.test(normTxt) && /(?:pts|points?|miles?|thank\s*you|aadvantage|available)/i.test(normTxt)) {
          tileSnippets.push(normTxt);
        }
      });
    root.querySelectorAll('*').forEach((el) => {
      const sr = (el as HTMLElement).shadowRoot;
      if (sr) collectFromRoot(sr);
    });
  };

  collectFromRoot(document);

  // Live layout-aware DOM walker (prevents detached cloneNode().innerText concatenating spans like "89761,947")
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'INPUT', 'TEXTAREA', 'OPTION', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'TEMPLATE', 'CANVAS', 'SVG', 'IMG', 'VIDEO', 'AUDIO', 'HEAD', 'META', 'LINK']);
  const BLOCK = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DETAILS', 'DIALOG', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'UL', 'BUTTON', 'LABEL']);
  const controlled = new Set<string>();
  document.querySelectorAll('[aria-expanded="false"][aria-controls]').forEach((t) => (t.getAttribute('aria-controls') ?? '').split(/\s+/).forEach((id) => id && controlled.add(id)));
  const parts: string[] = [];
  const nl = () => {
    if (parts.length && parts[parts.length - 1] !== '\n') parts.push('\n');
  };
  const walk = (node: Node, folded: boolean): void => {
    if (node.nodeType === 3) {
      const t = node.nodeValue ?? '';
      if (t.trim()) parts.push(t.replace(/\s+/g, ' '));
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    const el = node as Element;
    if (node.nodeType === 1) {
      const tag = el.tagName ? el.tagName.toUpperCase() : '';
      if (SKIP.has(tag) || el.getAttribute?.('type') === 'password' || (el as HTMLElement).isContentEditable) return;
      if (tag === 'SELECT') {
        const opts = Array.from((el as HTMLSelectElement).options ?? [])
          .map((o) => (o.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        if (opts.length) {
          nl();
          parts.push(opts.join(' | '));
          nl();
        }
        return;
      }
      let inFold = folded;
      let display = '';
      if (typeof getComputedStyle === 'function') {
        try {
          const cs = getComputedStyle(el);
          display = cs.display || '';
          if (!folded && (cs.display === 'none' || cs.visibility === 'hidden')) {
            const fold = (el.id && controlled.has(el.id)) || (el.parentElement?.tagName === 'DETAILS' && !(el.parentElement as HTMLDetailsElement).open && tag !== 'SUMMARY');
            if (!fold) return;
            inFold = true;
          }
        } catch {
          display = '';
        }
      }
      const block = BLOCK.has(tag) || /^(block|flex|grid|list-item|table|table-row|table-cell)$/.test(display);
      const boxed = !block && /^inline-/.test(display);
      if (block) nl();
      else if (boxed || tag === 'SPAN') parts.push(' ');
      const sr = (el as HTMLElement).shadowRoot;
      if (sr) {
        sr.childNodes.forEach((c) => walk(c, inFold));
      } else if (tag === 'SLOT') {
        const assigned = typeof (el as HTMLSlotElement).assignedNodes === 'function' ? (el as HTMLSlotElement).assignedNodes({ flatten: true }) : [];
        (assigned.length ? assigned : Array.from(el.childNodes)).forEach((c) => walk(c, inFold));
      } else {
        el.childNodes.forEach((c) => walk(c, inFold));
      }
      if (block) nl();
      else if (boxed || tag === 'SPAN') parts.push(' ');
      return;
    }
    el.childNodes.forEach((c) => walk(c, folded));
  };

  let text = '';
  if (document.body && typeof (document.body as { nodeType?: number }).nodeType === 'number') {
    walk(document.body, false);
    text = parts
      .join('')
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }
  if (!text && document.body) {
    text = (document.body as HTMLElement).innerText || document.body.textContent || '';
  }

  return {
    text,
    switcherLabels,
    ...(Object.keys(switcherAccountIds).length ? { switcherAccountIds } : {}),
    tileSnippets,
    selectedSwitcherLabel,
  };
}
