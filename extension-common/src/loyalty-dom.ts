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
}

const PROMO_RE = /\b(?:earn(?:ed|s)?|bonus|up to|get|offer|spend|welcome|refer(?:ral)?|limited time|transfer partners?|apr|annual fee)\b/i;
const SUMMARY_LABEL_RE =
  /(?:total\s+(?:available\s+)?(?:ultimate\s+rewards|thankyou|membership\s+rewards|points?|miles?)|combined\s+(?:balance|points?|miles?)|available\s+(?:ultimate\s+rewards|thankyou|membership\s+rewards|points?|miles?)|all\s+points?\s+available)\s*(?:balance)?\s*(?:is|:|-\s+)?\s*(?<![-$\u2212.\d,])(\d{1,3}(?:,\d{3})+|\d{1,9})(?![\d,]*\.\d)(?![\d,])\s*(?:pts|points?|miles?)?\b/i;
const SUMMARY_NUM_BEFORE_RE =
  /(?<![-$\u2212.\d,])(\d{1,3}(?:,\d{3})+|\d{1,9})(?![\d,]*\.\d)(?![\d,])\s*(?:total\s+)?(?:available\s+)?(?:ultimate\s+rewards®?|thankyou®?|membership\s+rewards®?)\s*(?:points?|pts|miles?)/i;

/**
 * Extracts card-level point candidates from structured tile/switcher snippets + flat text without hardcoding card names.
 * Rejects dollar amounts ($123.45) and signed negative strings (-220,014).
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

  const extractFromBlock = (block: string, allowLooseUnit = false) => {
    // Match card title + last-4 + unsigned point balance anywhere inside a tile/line/option block
    const unitPart = allowLooseUnit ? '(?:pts|points?|miles?)' : '(?:pts|points?|miles?)';
    const re = new RegExp(
      `([A-Za-z][A-Za-z0-9®™℠'&\\- ]{2,65}?)\\s*(?:\\(|,|\\s)*(?:\\.{3}|••|••••|\\*{2,}|x{2,}|ending\\s+in\\s*|#\\s*)(\\d{4,5})\\)?[^$\\n]{0,90}?(?<![-$\\u2212])(\\d{1,3}(?:,\\d{3})+|\\d{1,9})(?!\\.\\d{2}\\b)\\s*${unitPart}\\b`,
      'gi',
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(block))) {
      const fragment = block.slice(Math.max(0, m.index - 24), m.index + m[0].length);
      if (PROMO_RE.test(fragment)) continue;
      const cardName = m[1].replace(/\s+/g, ' ').trim();
      const last4 = m[2];
      const balance = Number(m[3].replace(/,/g, ''));
      if (!Number.isFinite(balance) || balance < 0) continue;
      if (/^(total|combined|all)\b/i.test(cardName)) continue;
      const key = `${last4}:${cardName.toLowerCase()}`;
      if (!cardsByKey.has(key)) {
        cardsByKey.set(key, {
          cardName,
          last4,
          balance: Math.round(balance),
          ...(selectedCardLast4 === last4 ? { isSelectedCard: true } : {}),
        });
      }
    }
  };

  for (const s of snippets) extractFromBlock(s, true);
  extractFromBlock(mergedText, false);

  let reportedTotal: number | undefined;
  for (const re of [SUMMARY_LABEL_RE, SUMMARY_NUM_BEFORE_RE]) {
    const m = re.exec(mergedText);
    if (m && !PROMO_RE.test(mergedText.slice(Math.max(0, m.index - 30), m.index))) {
      const n = Number(m[1].replace(/,/g, ''));
      if (Number.isFinite(n) && n >= 0) {
        reportedTotal = Math.round(n);
        break;
      }
    }
  }

  return {
    text: mergedText,
    cards: [...cardsByKey.values()],
    ...(reportedTotal !== undefined ? { reportedTotal } : {}),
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
