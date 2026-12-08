/**
 * The program catalog (ADR-035) and the account edit form (AwardWallet parity, Phase 2): types and the pure logic the
 * "Add a program" dialog and the edit form use.
 */
import type { AccountView } from './loyalty';

export type CatalogCategory = 'Credit Cards' | 'Airlines' | 'Hotels' | 'Rentals' | 'Trains' | 'Cruises' | 'Shopping' | 'Dining' | 'Surveys' | 'Parking' | 'Activities' | 'Other';

export interface CatalogEntry {
  type: 'program' | 'currency';
  code: string;
  name: string;
  shortName: string | null;
  kind: string;
  category: CatalogCategory;
  aliases: string[];
  domains: string[];
  popularity: number;
  syncModes: string[];
  centsPerPoint: number;
  valueSource: 'AWARDWALLET' | 'PROGRAM';
  origin: 'POINTWISE' | 'AWARDWALLET';
}

export interface CatalogResponse {
  total: number;
  categories: Array<{ category: CatalogCategory; label: string; count: number }>;
  results: CatalogEntry[];
  popular: CatalogEntry[];
  attribution: { text: string; url: string };
}

/** The live source: the member's browser, a sign-in stored on PointWise, or none (MANUAL). EMAIL is from before e-mails became a toggle. */
export type CredentialMode = 'EXTENSION' | 'SERVER_VAULT' | 'EMAIL' | 'MANUAL';

export interface CredentialStatus {
  stored: boolean;
  loginMasked: string | null;
  hasLogin2: boolean;
  hasLogin3: boolean;
  updatedAt: string | null;
  lastUsedAt: string | null;
  blocked: boolean;
}

/** The account fields this phase adds to AccountView. */
export interface AccountSettingsView {
  archived: boolean;
  doNotExpire: boolean;
  backgroundUpdating: boolean;
  dontUpdate: boolean;
  autoLogin: boolean;
  credentialMode: CredentialMode;
  /** program e-mails may update the account, alongside the live source */
  emailUpdates: boolean;
  credentialStored: boolean;
  loginMasked: string | null;
  balanceWatch: { startedAt: string; source: string | null; expectedPoints: number | null; requestedAt: string | null } | null;
  goalPoints: number | null;
  valueSource: 'ACCOUNT' | 'MEMBER' | 'AWARDWALLET' | 'PROGRAM';
  catalogCode: string | null;
  syncModes: string[];
  programDomain: string | null;
  /** the program's own expiry rule, beside an account's override (Phase 4) */
  programPolicy?: { type: string; months: number | null; verified: boolean; source: string | null };
}

export type ExpiryRule = '' | 'NEVER' | 'ACTIVITY' | 'FIXED' | 'WHILE_CARD_OPEN';
export const EXPIRY_RULES: Array<{ id: ExpiryRule; label: string }> = [
  { id: '', label: "Follow the program's rule" },
  { id: 'NEVER', label: 'Never expire' },
  { id: 'ACTIVITY', label: 'Expire after months without activity' },
  { id: 'FIXED', label: 'Expire a fixed number of months after earning' },
  { id: 'WHILE_CARD_OPEN', label: 'Kept while the card is open' },
];

/** "Expires after 18 months without activity (not verified)" */
export function ruleText(p: { type: string; months: number | null; verified?: boolean } | undefined): string {
  if (!p) return 'Unknown';
  const t = p.type === 'NEVER' ? 'Never expires' : p.type === 'ACTIVITY' ? `Expires after ${p.months ?? '?'} months without activity` : p.type === 'FIXED' ? `Expires ${p.months ?? '?'} months after earning` : p.type === 'WHILE_CARD_OPEN' ? 'Kept while the card is open' : 'Rule not known';
  return p.verified === false && p.type !== 'UNKNOWN' ? `${t} (not verified)` : t;
}

export type EditableAccount = AccountView & AccountSettingsView & { notes?: string | null };

/** "How PointWise gets the balance": one live source (or none); program e-mails are a separate toggle; typing is always allowed. */
export const LIVE_SOURCES: Array<{ id: Exclude<CredentialMode, 'EMAIL'>; label: string; hint: string }> = [
  { id: 'EXTENSION', label: 'My browser (extension)', hint: 'The PointWise extension reads the balance when you visit the program site. Nothing is stored.' },
  { id: 'SERVER_VAULT', label: 'Store sign-in on PointWise', hint: 'Encrypted on your PointWise server. The extension signs in with it for you; PointWise Sync uses it where it has a connector.' },
  { id: 'MANUAL', label: 'None', hint: 'No live source: program e-mails (if on) and what you type.' },
];

/** The stored mode as the form shows it: EMAIL (from before e-mails became a toggle) is no live source. */
export const liveSourceOf = (m: CredentialMode): Exclude<CredentialMode, 'EMAIL'> => (m === 'EMAIL' ? 'MANUAL' : m);

/** "Extension + e-mail", "Stored sign-in + e-mail", "E-mail", "By hand": what Refresh will use. */
export function sourcesText(s: { live: 'EXTENSION' | 'SERVER_VAULT' | 'NONE'; email: boolean }): string {
  const live = s.live === 'EXTENSION' ? 'Extension' : s.live === 'SERVER_VAULT' ? 'Stored sign-in' : null;
  if (live) return s.email ? `${live} + e-mail` : live;
  return s.email ? 'E-mail' : 'By hand';
}

export const SYNC_MODE_LABEL: Record<string, string> = { server: 'PointWise Sync', extension: 'Extension', browser: 'In your browser' };

/** The edit form's state: strings for inputs, booleans for toggles. */
export interface SettingsForm {
  profileId: string;
  nickname: string;
  accountNumber: string;
  expiresAt: string;
  doNotExpire: boolean;
  credentialMode: CredentialMode;
  emailUpdates: boolean;
  autoLogin: boolean;
  watch: boolean;
  watchSource: string;
  watchPoints: string;
  watchRequestedAt: string;
  backgroundUpdating: boolean;
  dontUpdate: boolean;
  archived: boolean;
  goalPoints: string;
  notes: string;
  expiryRule: ExpiryRule;
  expiryMonths: string;
}

const ymd = (s: string | null | undefined) => (s ? s.slice(0, 10) : '');

export function formFromAccount(a: EditableAccount): SettingsForm {
  return {
    profileId: a.profileId,
    nickname: a.nickname ?? '',
    accountNumber: '',
    expiresAt: ymd(a.expiresAt),
    doNotExpire: a.doNotExpire,
    credentialMode: liveSourceOf(a.credentialMode),
    emailUpdates: a.emailUpdates !== false,
    autoLogin: a.autoLogin,
    watch: !!a.balanceWatch,
    watchSource: a.balanceWatch?.source ?? '',
    watchPoints: a.balanceWatch?.expectedPoints != null ? String(a.balanceWatch.expectedPoints) : '',
    watchRequestedAt: ymd(a.balanceWatch?.requestedAt),
    backgroundUpdating: a.backgroundUpdating,
    dontUpdate: a.dontUpdate,
    archived: a.archived,
    goalPoints: a.goalPoints != null ? String(a.goalPoints) : '',
    notes: a.notes ?? '',
    expiryRule: (a.policy as { origin?: string }).origin === 'ACCOUNT' ? (a.policy.type as ExpiryRule) : '',
    expiryMonths: (a.policy as { origin?: string }).origin === 'ACCOUNT' && a.policy.months ? String(a.policy.months) : '',
  };
}

/** Problems that stop Save, by field. */
export function validateSettings(f: SettingsForm, credentialStored: boolean): Partial<Record<keyof SettingsForm, string>> {
  const e: Partial<Record<keyof SettingsForm, string>> = {};
  if (f.autoLogin && (!credentialStored || f.credentialMode !== 'SERVER_VAULT')) e.autoLogin = 'Auto-login needs a sign-in stored on PointWise.';
  if (f.watch && f.dontUpdate) e.watch = "Balance Watch needs updating: turn off Don't update.";
  if (f.watchPoints && !(Number(f.watchPoints) > 0)) e.watchPoints = 'Enter the number of points you expect.';
  if (f.goalPoints && !(Number(f.goalPoints) >= 0)) e.goalPoints = 'Enter a number of points.';
  if (f.accountNumber && f.accountNumber.trim().length < 2) e.accountNumber = 'Enter the full account number.';
  if ((f.expiryRule === 'ACTIVITY' || f.expiryRule === 'FIXED') && !(Number(f.expiryMonths) >= 1 && Number(f.expiryMonths) <= 240)) e.expiryMonths = 'Enter the number of months (1–240).';
  return e;
}

/** Only what changed, in the shape PATCH /loyalty/accounts/:id takes. */
export function settingsPatch(before: SettingsForm, f: SettingsForm): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (f.profileId !== before.profileId) out.profileId = f.profileId;
  if (f.nickname !== before.nickname) out.nickname = f.nickname.trim();
  if (f.accountNumber.trim()) out.accountNumber = f.accountNumber.trim();
  if (f.expiresAt !== before.expiresAt) out.expiresAt = f.expiresAt ? new Date(`${f.expiresAt}T00:00:00Z`).toISOString() : null;
  for (const k of ['doNotExpire', 'autoLogin', 'backgroundUpdating', 'dontUpdate', 'archived', 'emailUpdates'] as const) if (f[k] !== before[k]) out[k] = f[k];
  // the server vault is set by saving a sign-in, not here
  if (f.credentialMode !== before.credentialMode && f.credentialMode !== 'SERVER_VAULT') out.credentialMode = f.credentialMode;
  const watchChanged = f.watch !== before.watch || f.watchSource !== before.watchSource || f.watchPoints !== before.watchPoints || f.watchRequestedAt !== before.watchRequestedAt;
  if (watchChanged) {
    out.balanceWatch = f.watch
      ? {
          ...(f.watchSource.trim() ? { source: f.watchSource.trim() } : {}),
          ...(f.watchPoints ? { expectedPoints: Number(f.watchPoints) } : {}),
          ...(f.watchRequestedAt ? { requestedAt: new Date(`${f.watchRequestedAt}T00:00:00Z`).toISOString() } : {}),
        }
      : null;
  }
  if (f.goalPoints !== before.goalPoints) out.goalPoints = f.goalPoints ? Number(f.goalPoints) : null;
  if (f.notes !== before.notes) out.notes = f.notes;
  if (f.expiryRule !== before.expiryRule || f.expiryMonths !== before.expiryMonths) {
    out.expiryPolicyType = f.expiryRule || null;
    out.expiryPolicyMonths = (f.expiryRule === 'ACTIVITY' || f.expiryRule === 'FIXED') && f.expiryMonths ? Number(f.expiryMonths) : null;
  }
  return out;
}

/** Turning Don't update on turns off what depends on updating (the server does the same). */
export function applyToggle(f: SettingsForm, key: 'doNotExpire' | 'autoLogin' | 'watch' | 'backgroundUpdating' | 'dontUpdate' | 'archived', on: boolean): SettingsForm {
  const next = { ...f, [key]: on };
  if (key === 'dontUpdate' && on) Object.assign(next, { backgroundUpdating: false, watch: false, autoLogin: false });
  if ((key === 'backgroundUpdating' || key === 'watch') && on) next.dontUpdate = false;
  if (key === 'doNotExpire' && on) next.expiresAt = '';
  return next;
}

/** The banner at the top of the edit form: how this account stays up to date. */
export function liveSyncText(a: Pick<EditableAccount, 'syncModes' | 'credentialMode' | 'dontUpdate' | 'archived' | 'backgroundUpdating'> & { emailUpdates?: boolean }): { tone: 'green' | 'amber' | 'slate'; text: string } {
  if (a.archived) return { tone: 'slate', text: 'Archived: not updated and left out of your totals.' };
  if (a.dontUpdate) return { tone: 'slate', text: "Don't update is on: PointWise never refreshes this account." };
  const modes = a.syncModes.map((m) => SYNC_MODE_LABEL[m] ?? m);
  const via = sourcesText({ live: a.credentialMode === 'SERVER_VAULT' ? 'SERVER_VAULT' : a.credentialMode === 'EXTENSION' ? 'EXTENSION' : 'NONE', email: a.emailUpdates !== false }).toLowerCase();
  if (!a.backgroundUpdating) return { tone: 'amber', text: `Background updating is off. Updated only when you ask (${via}).` };
  if (modes.length) return { tone: 'green', text: `Live sync: ${modes.join(', ')} can update this program. Using: ${via}.` };
  return { tone: 'amber', text: `This program has no automatic update yet. Using: ${via}.` };
}

/** "123456789" → "•••••6789": at most the last 4 characters are ever shown. */
export const last4 = (s: string | null | undefined) => (s ? `••••${s.slice(-4)}` : '');

/** Program names in the catalog come HTML-escaped from the source in places. */
export const cleanName = (s: string) => s.replace(/&amp;/g, '&');
