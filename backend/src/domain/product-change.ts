/**
 * Product changes (pure): a card account that moved from one product to another keeps one account and number, e.g. a Platinum Card
 * converted to a Green Card. Each product's benefits belong to the dates the account had that product, so a credit is matched by the
 * benefits the account had when the credit posted.
 */
import { cardNameTerms } from "./benefit-detect";

const DAY = 86_400_000;

/** Issuers post a credit a little after the purchase; a benefit of the earlier product still takes credits this long after the change. */
export const CREDIT_GRACE_DAYS = 45;

export interface Lifespan {
  activeFrom?: Date | null;
  activeUntil?: Date | null;
}

/** Whether a benefit belonged to the account on this date (credits get the grace period after the product changed). */
export function benefitActiveAt(b: Lifespan, at: Date, kind: "PURCHASE" | "CREDIT" | string): boolean {
  if (b.activeFrom && at.getTime() < b.activeFrom.getTime()) return false;
  if (b.activeUntil) {
    const grace = kind === "CREDIT" ? CREDIT_GRACE_DAYS * DAY : 0;
    if (at.getTime() >= b.activeUntil.getTime() + grace) return false;
  }
  return true;
}

/** A short product name for labels: "The Platinum Card from American Express" → "Platinum". */
export function productLabel(cardName: string): string {
  const t = cardNameTerms(cardName);
  const words = t.length ? t : [cardName.trim()];
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const SUFFIX = / \((?:[^()]*), until \d{4}-\d{2}-\d{2}\)$/;

/** The name an earlier product's benefit keeps on the account: "Walmart+ membership credit (Platinum, until 2026-03-01)". */
export function retiredName(name: string, cardName: string, until: Date): string {
  return `${originalName(name)} (${productLabel(cardName)}, until ${day(until)})`.slice(0, 190);
}

/** The benefit's own name without the earlier-product label (matching and alias groups use this). */
export const originalName = (name: string): string => name.replace(SUFFIX, "");

/** The start of the UTC day a date falls on (a product change takes effect on a day, not an instant). */
export const utcDay = (d: Date): Date => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
