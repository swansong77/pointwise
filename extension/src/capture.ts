/**
 * Pure helpers for the PointWise loyalty capture extension (no browser APIs, so they are unit-tested in Node).
 *
 * What the extension does, and does not do:
 *  - runs only when the member clicks: "Capture this page" (activeTab), or "Refresh" (refresh.ts), which opens the
 *    program's own account page in a tab the member can see and reads it once they are signed in; never on a timer;
 *  - only on a program's own domain (a page on any other site is refused);
 *  - reads the page's visible text, never form fields, cookies, storage or passwords;
 *  - sends the text to the member's OWN PointWise server (https, or plain http on the home network only) with a revocable token that can only post loyalty
 *    snapshots and read the household list for the member picker (household.ts); the server parses the text and
 *    discards it.
 */

import { detectMemberName } from './household.js';

export const MAX_TEXT = 30_000;
export const MIN_TEXT = 10;

export type Category = 'AIRLINE' | 'HOTEL' | 'BANK' | 'OTHER';

export interface ProgramInfo {
  code: string;
  name: string;
  /** Airlines, Hotels, Bank rewards or Other (the PointWise catalog's grouping) */
  category?: Category;
  unit?: 'miles' | 'points';
  domains: string[];
  /** the other codes of the same program (a co-brand currency such as FRONTIER_MILES) */
  aliases?: string[];
  /** "Refresh" (refresh.ts): the account page with the balance; auto false = capture by hand only (note says why) */
  refresh?: { url: string; auto: boolean; note?: string };
  /** false: no tuned rules yet; PointWise reads the page generically and the member reviews what it read */
  tuned?: boolean;
}

export interface Payload {
  program: string;
  text: string;
  pageHash: string;
  capturedAt: string;
  /** the household member whose page this is (household.ts); their account of the program is updated */
  householdMemberId?: string;
  householdMemberRole?: string;
  /** a first name the page greets, checked by the server against the chosen member */
  detectedMemberName?: string;
  /** save to the chosen member although the page looks like another member's */
  confirmMember?: boolean;
  /** the account to update (a custom program, or one of several of the member's accounts) */
  accountId?: string;
  /** only say what the page shows; save nothing */
  preview?: boolean;
  /** the values the member confirmed or typed in the review form */
  fields?: ReviewFields;
}

/** What the member can confirm or correct before saving a partial reading. */
export interface ReviewFields {
  balance?: number;
  statusLevel?: string;
  statusDeadline?: string;
  expiresAt?: string;
  /** kept only when the account has no number yet; the last 4 characters at most */
  accountLast4?: string;
}

/** One field the server read from the page (GET-free: it comes back with every capture). */
export interface ReadField {
  field: 'balance' | 'pendingBalance' | 'statusLevel' | 'statusDeadline' | 'expiresAt' | 'memberDigits';
  value: string | number;
  confidence: number;
}

/** Who a capture is for, as the popup or the refresh chose it. */
export interface CaptureFor {
  householdMemberId: string;
  householdMemberRole: string;
  confirmMember?: boolean;
  /** one account of that member (a custom program, or one of several) */
  accountId?: string;
}

/** True when `host` is one of the program's domains or a subdomain of one. */
export function hostMatches(host: string, domains: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  return domains.some((d) => {
    const dd = d.toLowerCase().replace(/^www\./, '');
    return h === dd || h.endsWith(`.${dd}`);
  });
}

/** The program whose domain the page is on, or null. */
export function programForHost(host: string, programs: ProgramInfo[]): ProgramInfo | null {
  let best: { p: ProgramInfo; len: number } | null = null;
  for (const p of programs)
    for (const d of p.domains) if (hostMatches(host, [d]) && (!best || d.length > best.len)) best = { p, len: d.length };
  return best?.p ?? null;
}

/** Collapses whitespace and cuts the text to what the server accepts. */
export function trimText(text: string): string {
  return text.replace(/ /g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, MAX_TEXT);
}

/**
 * A host on this computer or the home network: localhost, a private IPv4 address (10/8, 172.16/12, 192.168/16) or a
 * .local name. Only these may be reached over plain http (the LAN address of a home server).
 */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([m[1], m[2], m[3], m[4]].some((x) => Number(x) > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 127;
}

/**
 * The server base URL, no path, no trailing slash: https anywhere (a Tailscale MagicDNS name, your own domain), or
 * plain http on this computer or the home network only. Returns null when it is not acceptable.
 */
export function normalizeServer(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isPrivateHost(u.hostname))) return null;
  return `${u.protocol}//${u.host}`;
}

/** True for a plain-http address (the token then travels unencrypted on the home network). */
export const isPlainHttp = (server: string) => server.startsWith('http:') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(server);

/** A personal access token looks like pw_pat_… */
export const tokenLooksValid = (t: string): boolean => /^pw_pat_[A-Za-z0-9_-]{20,160}$/.test(t.trim());

export async function sha256Hex(text: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export type CaptureCheck = { ok: true; program: ProgramInfo } | { ok: false; reason: string };

/** Decides whether this tab may be captured for the chosen program. */
export function checkCapture(url: string, chosenCode: string, programs: ProgramInfo[]): CaptureCheck {
  let host: string;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return { ok: false, reason: 'Only secure (https) pages can be captured.' };
    host = u.hostname;
  } catch {
    return { ok: false, reason: 'This page cannot be captured.' };
  }
  const program = programs.find((p) => p.code === chosenCode);
  if (!program) return { ok: false, reason: 'Choose a program first.' };
  if (!hostMatches(host, program.domains)) return { ok: false, reason: `This is not a ${program.name} page (${host}). Open your ${program.name} account page, then capture.` };
  return { ok: true, program };
}

export async function buildPayload(program: ProgramInfo, rawText: string, now: Date, member?: CaptureFor | null): Promise<Payload | { error: string }> {
  const text = trimText(rawText);
  if (text.length < MIN_TEXT) return { error: 'The page has no readable text yet. Wait for it to finish loading and try again.' };
  const payload: Payload = { program: program.code, text, pageHash: (await sha256Hex(text)).slice(0, 32), capturedAt: now.toISOString() };
  if (member) {
    payload.householdMemberId = member.householdMemberId;
    payload.householdMemberRole = member.householdMemberRole;
    const greeted = detectMemberName(text);
    if (greeted) payload.detectedMemberName = greeted;
    if (member.confirmMember) payload.confirmMember = true;
    if (member.accountId) payload.accountId = member.accountId;
  }
  return payload;
}

/** What the page-side script returns; runs inside the page, so it must be self-contained. */
export function pageTextScript(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('script,style,noscript,input,textarea,select,[type=password],iframe').forEach((n) => n.remove());
  return clone.innerText || clone.textContent || '';
}

export interface PostResult {
  ok: boolean;
  message: string;
  /** the page looks like this other member's: nothing was saved (switch, or confirm the chosen member) */
  mismatch?: { memberId: string; memberName: string; memberRole: string };
  /** only part of the page could be read (or the program has no tuned rules): nothing saved; show the review form */
  review?: boolean;
  /** what the server read, field by field */
  parsed?: ReadField[];
  /** the account that was updated */
  accountId?: string | null;
}

/** Sends a capture to the member's PointWise server and turns the answer into one sentence. */
export async function postSnapshot(server: string, token: string, payload: Payload, fetchFn: typeof fetch = fetch): Promise<PostResult> {
  try {
    const r = await fetchFn(`${server}/api/v1/loyalty/ingest/snapshot`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(payload) });
    const body = (await r.json().catch(() => ({}))) as { accepted?: boolean; reason?: string; message?: string | string[]; applied?: number; confirmed?: number; kept?: number; conflicts?: number; unmatched?: string | null; mismatch?: PostResult['mismatch']; member?: { name: string } | null; review?: boolean; preview?: boolean; parsed?: ReadField[]; accountId?: string | null };
    const parsed = Array.isArray(body.parsed) ? body.parsed : undefined;
    if (r.status === 401) return { ok: false, message: 'PointWise did not accept the token. Create a new one in PointWise → Loyalty → Imports.' };
    if (!r.ok) return { ok: false, message: (Array.isArray(body.message) ? body.message[0] : body.message) ?? `PointWise answered ${r.status}.` };
    if (body.accepted === false && body.mismatch?.memberId) return { ok: false, message: body.reason ?? 'This page looks like another household member\'s.', mismatch: body.mismatch, parsed };
    if (body.preview) return { ok: true, message: 'Read, not saved.', parsed };
    if (body.accepted === false && body.review) return { ok: false, review: true, message: body.reason ?? 'Check what the page shows, then save.', parsed: parsed ?? [] };
    if (body.accepted === false) return { ok: false, message: body.reason ?? 'Nothing recognisable on this page.', parsed };
    if (body.unmatched) return { ok: false, message: body.unmatched, parsed };
    return { ok: true, accountId: body.accountId ?? null, parsed, message: `Sent${body.member?.name ? ` for ${body.member.name}` : ''}. ${body.applied ?? 0} updated, ${body.confirmed ?? 0} confirmed, ${body.kept ?? 0} kept as they were${body.conflicts ? `, ${body.conflicts} need your decision in PointWise` : ''}.` };
  } catch {
    return { ok: false, message: 'Could not reach your PointWise server. Check the address.' };
  }
}
