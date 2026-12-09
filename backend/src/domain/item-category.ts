/**
 * What an item people plan to buy probably is (pure): "MacBook Pro" → an online/retail electronics purchase, "Hilton stay" → hotels,
 * "international flight" → airlines. A hint, never a fact: the planner uses it only when no merchant was named, and says so.
 * First matching rule wins, so more specific rules come first.
 */
export const ITEM_HINT_VERSION = 'item-category/1';

export interface ItemHint {
  /** spend category slug (see seed/categories.ts) */
  categorySlug: string;
  /** a merchant the item is usually bought from, when one is obvious */
  merchantHint: string | null;
  /** what the item was read as, for display */
  label: string;
  /** 0–1: how sure the reading is */
  confidence: number;
}

const RULES: Array<[RegExp, ItemHint]> = [
  [/\b(iphone|ipad|macbook|mac ?mini|imac|airpods|apple watch|apple tv|vision pro)\b/i, { categorySlug: 'online-shopping', merchantHint: 'Apple', label: 'Apple product', confidence: 0.85 }],
  [/\b(disney|disneyland|disney world|magic kingdom|epcot)\b/i, { categorySlug: 'entertainment', merchantHint: 'Disney', label: 'Disney tickets or stay', confidence: 0.7 }],
  [/\b(international flight|flight|flights|airfare|plane ticket|airline ticket|plane tickets)\b/i, { categorySlug: 'airlines', merchantHint: null, label: 'Flight', confidence: 0.8 }],
  [/\b(cruise|cruises)\b/i, { categorySlug: 'travel', merchantHint: null, label: 'Cruise', confidence: 0.75 }],
  [/\b(car rental|rental car|rent a car)\b/i, { categorySlug: 'car-rental', merchantHint: null, label: 'Car rental', confidence: 0.85 }],
  [/\b(hotel|resort|lodging|airbnb|vacation rental|stay|nights?)\b/i, { categorySlug: 'hotels', merchantHint: null, label: 'Hotel stay', confidence: 0.7 }],
  [/\b(uber|lyft|taxi|rideshare|train ticket|amtrak|subway)\b/i, { categorySlug: 'transit', merchantHint: null, label: 'Transit', confidence: 0.75 }],
  [/\b(appliance|appliances|refrigerator|fridge|washer|dryer|dishwasher|furniture|lumber|hardware|paint|home improvement|flooring|roofing)\b/i, { categorySlug: 'home-improvement', merchantHint: null, label: 'Home improvement', confidence: 0.7 }],
  [/\b(laptop|computer|tv|television|monitor|camera|console|playstation|xbox|electronics|headphones|tablet|phone)\b/i, { categorySlug: 'online-shopping', merchantHint: null, label: 'Electronics', confidence: 0.6 }],
  [/\b(dinner|lunch|brunch|breakfast|restaurant|dining|takeout|take-out|coffee|bar tab)\b/i, { categorySlug: 'dining', merchantHint: null, label: 'Dining', confidence: 0.8 }],
  [/\b(gas|gasoline|fuel|fill ?up)\b/i, { categorySlug: 'gas', merchantHint: null, label: 'Gas', confidence: 0.85 }],
  [/\b(groceries|grocery|supermarket|produce)\b/i, { categorySlug: 'groceries', merchantHint: null, label: 'Groceries', confidence: 0.85 }],
  [/\b(prescription|pharmacy|medicine|vitamins)\b/i, { categorySlug: 'drugstores', merchantHint: null, label: 'Drugstore', confidence: 0.8 }],
  [/\b(streaming|netflix|spotify|subscription)\b/i, { categorySlug: 'streaming', merchantHint: null, label: 'Streaming', confidence: 0.7 }],
  [/\b(phone bill|wireless|internet bill|cable bill)\b/i, { categorySlug: 'phone-internet', merchantHint: null, label: 'Phone or internet', confidence: 0.8 }],
  [/\b(office supplies|printer (?:ink|paper)|toner|stationery|copy paper)\b/i, { categorySlug: 'office-supplies', merchantHint: null, label: 'Office supplies', confidence: 0.8 }],
  [/\b(tickets?|concert|movie|show|theater|theatre|sports game)\b/i, { categorySlug: 'entertainment', merchantHint: null, label: 'Entertainment', confidence: 0.65 }],
  [/\b(wholesale|bulk)\b/i, { categorySlug: 'wholesale-clubs', merchantHint: null, label: 'Wholesale club', confidence: 0.6 }],
];

export function hintForItem(item: string | null | undefined): ItemHint | null {
  const text = (item ?? '').trim();
  if (!text) return null;
  for (const [re, hint] of RULES) if (re.test(text)) return { ...hint };
  return null;
}

const HOST_TO_MERCHANT: Array<[RegExp, string]> = [
  [/amazon\./i, 'Amazon'],
  [/bestbuy\./i, 'Best Buy'],
  [/costco\./i, 'Costco'],
  [/walmart\./i, 'Walmart'],
  [/target\./i, 'Target'],
  [/homedepot\./i, 'Home Depot'],
  [/lowes\./i, 'Lowes'],
  [/apple\./i, 'Apple'],
  [/marriott\./i, 'Marriott'],
  [/hilton\./i, 'Hilton'],
  [/hyatt\./i, 'Hyatt'],
  [/delta\./i, 'Delta'],
  [/united\./i, 'United'],
  [/aa\./i, 'American Airlines'],
  [/southwest\./i, 'Southwest'],
  [/expedia\./i, 'Expedia'],
];

export interface ParsedShoppingInput {
  merchantText: string | null;
  itemText: string | null;
  sku: string | null;
  fromUrl: boolean;
}

/** Resolves a URL, product SKU, or plain text into clean merchant & item hints. */
export function parseShoppingInput(raw: { merchantText?: string | null; item?: string | null }): ParsedShoppingInput {
  let merchantText = raw.merchantText?.trim() || null;
  let itemText = raw.item?.trim() || null;
  let sku: string | null = null;
  let fromUrl = false;

  const extractUrl = (s: string | null) => {
    if (!s || !/^https?:\/\//i.test(s)) return null;
    try {
      return new URL(s);
    } catch {
      return null;
    }
  };

  const url = extractUrl(itemText) ?? extractUrl(merchantText);
  if (url) {
    fromUrl = true;
    const host = url.hostname.toLowerCase();
    if (!merchantText || /^https?:\/\//i.test(merchantText)) {
      const hit = HOST_TO_MERCHANT.find(([re]) => re.test(host));
      merchantText = hit ? hit[1] : host.replace(/^www\./, '').split('.')[0] ?? null;
    }
    const skuMatch =
      url.searchParams.get('skuId') ??
      url.pathname.match(/\/dp\/([A-Z0-9]{8,12})/i)?.[1] ??
      url.pathname.match(/\/ip\/[^/]+\/(\d{6,12})/i)?.[1] ??
      null;
    if (skuMatch) sku = skuMatch;
    const slugWords = url.pathname
      .replace(/\.[a-z0-9]+$/i, '')
      .split(/[/-]+/)
      .filter((w) => w.length >= 3 && !/^(dp|gp|site|ip|product|buy|p)$/i.test(w) && !/^\d{6,}$/.test(w))
      .slice(0, 8)
      .join(' ');
    if ((!itemText || /^https?:\/\//i.test(itemText)) && slugWords) itemText = slugWords;
  }

  if (!sku && itemText) {
    const m = itemText.match(/\b(?:SKU[:\s#-]*|B0)([A-Z0-9]{6,12})\b/i);
    if (m) sku = m[0].replace(/^SKU[:\s#-]*/i, '');
  }

  return { merchantText, itemText, sku, fromUrl };
}

export interface MerchantExclusionRule {
  requireNetwork?: 'VISA';
  excludedCategory?: string;
  warning: string;
}

/** Real-world merchant acceptance & issuer category exclusions (pure rule table). */
export function merchantExclusionFor(merchantName: string | null | undefined, chosenCategorySlug: string | null | undefined): MerchantExclusionRule | null {
  const name = (merchantName ?? '').toLowerCase();
  if (!name) return null;
  if (name.includes('costco')) {
    return {
      requireNetwork: 'VISA',
      warning: 'Costco U.S. warehouses accept Visa credit cards only (Mastercard/Amex are accepted online only) and exclude supermarket/grocery multipliers.',
    };
  }
  if ((name.includes('walmart') || name.includes('target')) && chosenCategorySlug === 'groceries') {
    return {
      excludedCategory: 'groceries',
      warning: `${merchantName} is treated as a superstore/discount store and is typically excluded from card grocery bonus categories.`,
    };
  }
  return null;
}

const PROTECTION_KEYWORDS = /\b(macbook|iphone|ipad|imac|laptop|computer|tv|television|monitor|camera|console|playstation|xbox|appliance|refrigerator|fridge|washer|dryer|dishwasher|electronics|headphones|tablet|phone)\b/i;

export function isProtectedDurablesPurchase(hint: ItemHint | null, itemText: string | null | undefined): boolean {
  if (hint && (hint.categorySlug === 'online-shopping' || hint.categorySlug === 'home-improvement') && /apple product|electronics|home improvement/i.test(hint.label)) {
    return true;
  }
  return PROTECTION_KEYWORDS.test(itemText ?? '');
}
