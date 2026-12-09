/**
 * Loyalty page capture & snapshot helpers for PointWise Companion.
 */
import { detectMemberName } from './household.js';
import {
  analyzeRewardsExtraction,
  pageRewardsExtractionScript,
  parseRewardsExtraction,
  type CardBalanceCandidate,
  type ExtractionDiagnostics,
  type ParsedRewardsExtraction,
  type RawPageExtraction,
} from './common/loyalty-dom.js';
import { hostMatches, sha256Hex } from './common/net.js';
export { hostMatches, isPlainHttp, isPrivateHost, normalizeServer, sha256Hex, tokenLooksValid } from './common/net.js';
export {
  analyzeRewardsExtraction,
  pageRewardsExtractionScript,
  parseRewardsExtraction,
  type CardBalanceCandidate,
  type ExtractionDiagnostics,
  type ParsedRewardsExtraction,
  type RawPageExtraction,
};

export const MAX_TEXT = 30_000;
export const MIN_TEXT = 10;

export type Category = 'AIRLINE' | 'HOTEL' | 'BANK' | 'OTHER';

export interface ProgramInfo {
  code: string;
  name: string;
  category?: Category;
  unit?: 'miles' | 'points';
  domains: string[];
  aliases?: string[];
  refresh?: { url: string; auto: boolean; note?: string };
  tuned?: boolean;
}

export interface Payload {
  program: string;
  text: string;
  pageHash: string;
  capturedAt: string;
  householdMemberId?: string;
  householdMemberRole?: string;
  detectedMemberName?: string;
  confirmMember?: boolean;
  accountId?: string;
  preview?: boolean;
  reportedTotal?: number;
  captureSessionId?: string;
  confirmOverride?: boolean;
  cards?: CardBalanceCandidate[];
  fields?: ReviewFields;
}

export interface ReviewFields {
  balance?: number;
  statusLevel?: string;
  statusDeadline?: string;
  expiresAt?: string;
  accountLast4?: string;
}

export interface ReadField {
  field: 'balance' | 'pendingBalance' | 'statusLevel' | 'statusDeadline' | 'expiresAt' | 'memberDigits';
  value: string | number;
  confidence: number;
}

export interface CaptureFor {
  householdMemberId: string;
  householdMemberRole: string;
  confirmMember?: boolean;
  accountId?: string;
}

export function programForHost(host: string, programs: ProgramInfo[]): ProgramInfo | null {
  let best: { p: ProgramInfo; len: number } | null = null;
  for (const p of programs) {
    for (const d of p.domains) if (hostMatches(host, [d]) && (!best || d.length > best.len)) best = { p, len: d.length };
  }
  return best?.p ?? null;
}

export function trimText(text: string): string {
  return text.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, MAX_TEXT);
}

export type CaptureCheck = { ok: true; program: ProgramInfo } | { ok: false; reason: string };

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

export function pageTextScript(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('script,style,noscript,input,textarea,select,[type=password],iframe').forEach((n) => n.remove());
  return clone.innerText || clone.textContent || '';
}

export interface EcosystemCaptureSummary {
  programCode: string;
  accountId: string | null;
  cardsUpdated: number;
  calculatedBalance: number | null;
  verificationStatus: string | null;
  unmatched?: string | null;
}

export interface ConflictDetail {
  field: string;
  from: unknown;
  to: unknown;
  reason: string;
}

export interface SnapshotDiagnostics {
  stage: 'STORED' | 'EXTRACTED' | 'SELECTOR_MISMATCH' | 'NOT_REWARDS_PAGE' | 'PARTIAL';
  detectedRewardsPage: boolean;
  cardsDiscovered: Array<{ cardName: string; last4?: string; balance: number; programCode: string; unit?: string }>;
  programsDiscovered: string[];
  balancesExtracted: number;
  balancesStored: number;
  validationResults: string;
  summary: string;
}

export interface PostResult {
  ok: boolean;
  message: string;
  mismatch?: { memberId: string; memberName: string; memberRole: string };
  review?: boolean;
  parsed?: ReadField[];
  accountId?: string | null;
  conflicts?: number;
  pendingConflicts?: ConflictDetail[];
  ecosystemBreakdown?: EcosystemCaptureSummary[];
  diagnostics?: SnapshotDiagnostics;
  verification?: {
    status: 'UNVERIFIED' | 'MATCHED' | 'MISMATCH' | 'PARTIAL';
    calculatedBalance: number | null;
    reportedBalance: number | null;
    delta: number | null;
    cardsUpdated: number;
  } | null;
}

export async function postSnapshot(server: string, token: string, payload: Payload, fetchFn: typeof fetch = fetch): Promise<PostResult> {
  try {
    const r = await fetchFn(`${server}/api/v1/loyalty/ingest/snapshot`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
    });
    const body = (await r.json().catch(() => ({}))) as {
      accepted?: boolean;
      reason?: string;
      message?: string | string[];
      applied?: number;
      confirmed?: number;
      kept?: number;
      conflicts?: number;
      unmatched?: string | null;
      mismatch?: PostResult['mismatch'];
      member?: { name: string } | null;
      review?: boolean;
      preview?: boolean;
      parsed?: ReadField[];
      accountId?: string | null;
      verification?: PostResult['verification'];
      ecosystemBreakdown?: EcosystemCaptureSummary[];
      pendingConflicts?: ConflictDetail[];
      diagnostics?: SnapshotDiagnostics;
    };
    const parsed = Array.isArray(body.parsed) ? body.parsed : undefined;
    if (r.status === 401) return { ok: false, message: 'PointWise did not accept the token. Create a Companion token in Settings → Integrations.' };
    if (!r.ok) return { ok: false, message: (Array.isArray(body.message) ? body.message[0] : body.message) ?? `PointWise answered ${r.status}.` };
    if (body.accepted === false && body.mismatch?.memberId) return { ok: false, message: body.reason ?? 'This page looks like another household member\'s.', mismatch: body.mismatch, parsed, diagnostics: body.diagnostics };
    if (body.preview) return { ok: true, message: 'Read, not saved.', parsed, diagnostics: body.diagnostics };
    if (body.accepted === false && body.review) return { ok: false, review: true, message: body.reason ?? 'Check what the page shows, then save.', parsed: parsed ?? [], diagnostics: body.diagnostics };
    if (body.accepted === false) return { ok: false, message: body.reason ?? 'Nothing recognisable on this page.', parsed, diagnostics: body.diagnostics };
    if (body.unmatched) return { ok: false, message: body.unmatched, parsed, diagnostics: body.diagnostics };
    const eco = body.ecosystemBreakdown?.filter((e) => e.cardsUpdated > 0) ?? [];
    const vNote = eco.length > 1
      ? ` ${eco.map((e) => `${e.programCode}: ${e.cardsUpdated} card(s)`).join(', ')}.`
      : body.verification
        ? ` ${body.verification.cardsUpdated} card(s)${body.verification.status === 'MATCHED' ? ' (Matched)' : body.verification.status === 'MISMATCH' ? ` (Diff ${body.verification.delta})` : ' (Partial)'}.`
        : '';
    const conflictNote = body.conflicts
      ? body.pendingConflicts?.[0]?.reason
        ? ` ${body.conflicts} need confirmation: ${body.pendingConflicts[0].reason}`
        : ` ${body.conflicts} need your decision in PointWise.`
      : '';
    return {
      ok: true,
      accountId: body.accountId ?? null,
      parsed,
      conflicts: body.conflicts ?? 0,
      pendingConflicts: body.pendingConflicts,
      ecosystemBreakdown: body.ecosystemBreakdown,
      verification: body.verification ?? null,
      diagnostics: body.diagnostics,
      message: `Sent${body.member?.name ? ` for ${body.member.name}` : ''}. ${body.applied ?? 0} updated, ${body.confirmed ?? 0} confirmed, ${body.kept ?? 0} kept.${vNote}${conflictNote}`,
    };
  } catch {
    return { ok: false, message: 'Could not reach your PointWise server. Check the address.' };
  }
}
