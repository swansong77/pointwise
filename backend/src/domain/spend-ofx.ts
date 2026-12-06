/**
 * OFX / QFX statements (the "Quicken" or "Money" download most banks offer) → statement rows. Pure.
 *
 * Reads both OFX 1.x (SGML: tags without closing tags) and OFX 2.x (XML). Each <STMTTRN> is one transaction:
 * DTPOSTED (date), TRNAMT (amount, from the account holder's side: a purchase is negative), NAME / MEMO (description),
 * FITID (the bank's own transaction id, used as the duplicate key). DTSTART / DTEND give the statement period.
 * ACCTID gives the account number; only its last 4 or 5 digits are kept, the rest is dropped here.
 */
import { createHash } from "crypto";
import { classify, normalizeDescriptor, StatementError, type StatementParse, type StatementRow } from "./spend";
import type { PdfPeriod } from "./spend-pdf";

/** Whether a file is OFX: by name, or by its header ("OFXHEADER:100" or an <OFX> element near the start). */
export function looksLikeOfx(name: string, head: string): boolean {
  return /\.(ofx|qfx)$/i.test(name) || /^\s*(OFXHEADER\s*:|<\?xml[^>]*\?>\s*<\?OFX|<OFX>)/i.test(head) || /<OFX>/i.test(head.slice(0, 2000));
}

const decode = (s: string) =>
  s
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .trim();

/** The value of a tag inside a block: "<TAG>value" (SGML) or "<TAG>value</TAG>" (XML). */
function tag(block: string, name: string): string | null {
  const m = new RegExp(`<${name}>([^<\\r\\n]*)`, "i").exec(block);
  const v = m ? decode(m[1]) : "";
  return v || null;
}

/** OFX date "20261105", "20261105120000.000[-5:EST]" → UTC midnight of that day. */
export function ofxDate(v: string | null): Date | null {
  const m = v ? /^(\d{4})(\d{2})(\d{2})/.exec(v) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null;
}

const cents = (v: string | null): number | null => {
  if (!v) return null;
  const n = Number(v.replace(/,/g, "").replace(/^\+/, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

export interface OfxParse extends StatementParse {
  period: PdfPeriod;
  /** last 4 or 5 digits of ACCTID, never more */
  accountDigits: string | null;
}

export function parseStatementOfx(text: string, walletCardId: string, opts: { maxRows?: number } = {}): OfxParse {
  if (!/<OFX>/i.test(text)) throw new StatementError("This file is not an OFX / QFX statement.");
  const max = opts.maxRows ?? 5000;
  const blocks = text.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>|<\/BANKTRANLIST>/i)[0]);
  const rows: StatementRow[] = [];
  const errors: StatementParse["errors"] = [];
  const seen = new Map<string, number>();
  blocks.slice(0, max).forEach((b, i) => {
    const date = ofxDate(tag(b, "DTPOSTED")) ?? ofxDate(tag(b, "DTUSER"));
    const amount = cents(tag(b, "TRNAMT"));
    const desc = [tag(b, "NAME"), tag(b, "MEMO")].filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, 200) || tag(b, "TRNTYPE") || "";
    if (!date || amount === null || !desc) {
      errors.push({ line: i + 1, message: `Transaction ${i + 1}: ${!date ? "no date" : amount === null ? "no amount" : "no description"}` });
      return;
    }
    // OFX amounts are from the account holder's side (a purchase is negative); PointWise's are the card's (positive)
    const signed = -amount;
    const fitid = tag(b, "FITID");
    const base = `${walletCardId}|${date.toISOString().slice(0, 10)}|${signed}|${normalizeDescriptor(desc)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    rows.push({
      occurredAt: date,
      description: desc,
      signedCents: signed,
      kind: classify(desc, signed),
      amountCents: Math.abs(signed),
      bankCategory: null,
      externalId: `ofx:${createHash("sha256").update(fitid ? `${walletCardId}|fitid|${fitid}` : `${base}|${n}`).digest("hex").slice(0, 40)}`,
    });
  });
  if (blocks.length > max) errors.push({ line: max + 1, message: `Only the first ${max} transactions were read` });
  const acct = tag(text, "ACCTID")?.replace(/[^0-9A-Za-z]/g, "") ?? "";
  // Amex numbers have 15 digits and Amex prints the last 5; every other card, the last 4
  const digits = /\d{4,5}$/.exec(acct)?.[0] ?? null;
  return {
    rows,
    errors,
    columns: { date: "DTPOSTED", description: "NAME", amount: "TRNAMT", category: null },
    purchasesAre: "positive",
    period: { start: ofxDate(tag(text, "DTSTART")), end: ofxDate(tag(text, "DTEND")) },
    accountDigits: digits ? digits.slice(-(acct.length === 15 && digits.length === 5 ? 5 : 4)) : null,
  };
}
