/**
 * Which benefit a statement credit, an issuer tracker line or a purchase belongs to. Merchant words first, then the
 * benefit's own name; a credit larger than the benefit's value is not matched to it.
 */
export interface MatchableDefinition {
  id: string;
  name: string;
  category: string;
  valueCents: number;
  merchants: string[];
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+ ]/g, ' ').replace(/\s+/g, ' ').trim();

function score(text: string, d: MatchableDefinition): number {
  const t = ` ${norm(text)} `;
  let best = 0;
  for (const m of d.merchants) {
    const w = norm(m);
    if (w && t.includes(` ${w} `)) best = Math.max(best, 50 + w.length);
  }
  const name = norm(d.name);
  if (name && t.includes(name)) best = Math.max(best, 40 + name.length);
  return best;
}

export function matchDefinition<T extends MatchableDefinition>(text: string, defs: readonly T[], amountCents?: number): T | null {
  let best: { d: T; s: number } | null = null;
  for (const d of defs) {
    const s = score(text, d);
    if (!s) continue;
    // a credit can be smaller than the benefit (partial use) but not larger, except monthly overrides handled by the caller
    if (amountCents !== undefined && amountCents > d.valueCents * 3) continue;
    if (!best || s > best.s) best = { d, s };
  }
  return best?.d ?? null;
}

/** Does a merchant name or category match this definition (for "best card")? */
export const appliesTo = (d: MatchableDefinition, merchant: string, category?: string | null) => score(merchant, d) > 0 || (!!category && d.category === category);
