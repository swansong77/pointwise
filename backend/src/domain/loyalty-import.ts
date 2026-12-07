/**
 * Loyalty Membership Tracker import (docs/loyalty-tracker-spreadsheet.md): pure parsing of the five data sheets —
 * Loyalty_Programs, Certificates, Credits, Elite Status and Cashback — from an .xlsx workbook, a .csv file or a published
 * Google Sheet. The workbook's Summary, Expiration Dashboard, Dropdown options and Dependent lists tabs are skipped. No database access here: matching against the catalog and the member's existing data takes plain lists.
 *
 * Rules
 * - Header rows are found by name (any of several aliases) in the first 25 rows, so title rows above them are fine.
 * - A combined CSV may hold every sheet, with a "Sheet" column saying which one each row belongs to.
 * - Account numbers keep only their last 4 characters; the full number is never stored from an import.
 * - "Estimated Value" on a certificate row is the value of the whole row (all of its quantity).
 * - A balance written as money ("$12.34") on a cash program is converted to cents.
 * - A row whose identifying cells are empty (the formatted, formula-only rows of the template) is not a row.
 */
import { Cell, ImportIssue, norm, parseCsv, parseMoney, parseOpenDate, Sheet, tokenSimilarity } from './import';

export type LoyaltySheetKind = 'PROGRAMS' | 'CERTIFICATES' | 'CREDITS' | 'STATUS' | 'CASHBACK' | 'TRIPS';
export type ProgramType =
  | 'AIRLINE' | 'HOTEL' | 'CARD_REWARDS' | 'CASHBACK' | 'MERCHANT' | 'DINING' | 'CRUISE' | 'RENTAL_CAR' | 'SHOPPING' | 'GAS' | 'ENTERTAINMENT' | 'MEMBERSHIP' | 'OTHER';
export type CertCategory = 'FREE_NIGHT' | 'COMPANION' | 'UPGRADE' | 'TRAVEL_CREDIT' | 'OTHER';
export type CertStatus = 'AVAILABLE' | 'RESERVED' | 'USED' | 'EXPIRED';
export type StatusKind = 'AIRLINE' | 'HOTEL' | 'RENTAL_CAR' | 'CRUISE' | 'CARD';
export type Relationship = 'SELF' | 'SPOUSE' | 'PARTNER' | 'CHILD' | 'PARENT' | 'BUSINESS_PARTNER' | 'OTHER';

/** The spreadsheet's program types, and what each becomes in PointWise. */
export const PROGRAM_TYPES: Array<{ label: string; type: ProgramType; kind: string }> = [
  { label: 'Airline', type: 'AIRLINE', kind: 'AIRLINE' },
  { label: 'Hotel', type: 'HOTEL', kind: 'HOTEL' },
  { label: 'Credit Card Rewards', type: 'CARD_REWARDS', kind: 'OTHER' },
  { label: 'Cashback', type: 'CASHBACK', kind: 'SHOPPING' },
  { label: 'Merchant Rewards', type: 'MERCHANT', kind: 'MERCHANT' },
  { label: 'Dining Program', type: 'DINING', kind: 'DINING' },
  { label: 'Cruise Line', type: 'CRUISE', kind: 'CRUISE' },
  { label: 'Rental Car', type: 'RENTAL_CAR', kind: 'RENTAL_CAR' },
  { label: 'Shopping Portal', type: 'SHOPPING', kind: 'SHOPPING' },
  { label: 'Gas Rewards', type: 'GAS', kind: 'GAS' },
  { label: 'Entertainment Rewards', type: 'ENTERTAINMENT', kind: 'ENTERTAINMENT' },
  { label: 'Other', type: 'OTHER', kind: 'OTHER' },
  // Global Entry, a passport, Priority Pass…: a membership (Status & Memberships), not a points account
  { label: 'Membership', type: 'MEMBERSHIP', kind: 'OTHER' },
];
/** Registry programs whose balance is money (kept in cents, one unit = 1¢), so "12.34" in a sheet means $12.34. */
export const CASH_PROGRAMS = new Set(['WALMART_REWARDS', 'TARGET_CIRCLE', 'WALGREENS_CASH', 'CVS_EXTRACARE', 'SHELL_FUEL', 'BPME_REWARDS']);

export const CERT_STATUSES: CertStatus[] = ['AVAILABLE', 'RESERVED', 'USED', 'EXPIRED'];
export const RELATIONSHIP_LABELS: Array<[Relationship, string]> = [
  ['SELF', 'Me'],
  ['SPOUSE', 'Spouse'],
  ['PARTNER', 'Partner'],
  ['CHILD', 'Child'],
  ['PARENT', 'Parent'],
  ['BUSINESS_PARTNER', 'Business Partner'],
  ['OTHER', 'Other'],
];

// ───────────── parsed rows ─────────────

interface RowRef {
  sheet: string;
  rowNumber: number;
  owner: string;
  /** a relationship the row states ("Spouse"), used when the owner becomes a new household member */
  relationship: Relationship | null;
}

/** A trip or booking on the Trips sheet (AwardWallet parity, Phase 5). Only the last 4 of a confirmation are kept. */
export interface ParsedTrip extends RowRef {
  kind: 'FLIGHT' | 'HOTEL' | 'CAR' | 'TRAIN' | 'CRUISE' | 'OTHER';
  provider: string;
  title: string;
  startAt: Date;
  endAt: Date | null;
  origin: string | null;
  destination: string | null;
  confirmationLast4: string | null;
  pointsUsed: number | null;
  cashCents: number | null;
  notes: string | null;
}

export interface ParsedProgram extends RowRef {
  type: ProgramType;
  programName: string;
  accountLast4: string | null;
  /** Account Number held a sign-in e-mail, which is not kept (said on the row, not reported as a problem) */
  emailInAccount?: boolean;
  statusLevel: string | null;
  balance: number;
  /** the balance read as money, for cash-back sites and cash programs */
  cashCents: number | null;
  centsPerPoint: number | null;
  estimatedValueCents: number | null;
  lastUpdated: Date | null;
  expiresAt: Date | null;
  statusExpiresAt: Date | null;
  active: boolean;
  lastActivityAt: Date | null;
  /** "Expiry Rule" and "Cards / Notes", kept as the account's notes */
  notes: string | null;
  /** the edit form's settings, when the sheet has the columns (null: leave as is) */
  archived?: boolean | null;
  doNotExpire?: boolean | null;
  updating?: 'BACKGROUND' | 'MANUAL' | 'OFF' | null;
  goalPoints?: number | null;
  /** the account's own expiry rule, read from Expiry Months and Expiry Rule */
  expiryRule?: { type: 'NEVER' | 'ACTIVITY' | 'FIXED' | 'WHILE_CARD_OPEN'; months: number | null } | null;
}

/** A travel or statement credit on the Credits sheet (kept as a travel-credit certificate with a cash value). */
export interface ParsedCredit extends RowRef {
  program: string;
  creditType: string;
  /** the card or benefit it comes from ("Venture X"); two credits of one type from two cards are two rows */
  source: string | null;
  balanceCents: number | null;
  annualCents: number | null;
  expiresAt: Date | null;
  status: CertStatus;
  resets: string | null;
  lastUpdated: Date | null;
  notes: string | null;
}

export interface ParsedCertificate extends RowRef {
  program: string;
  name: string;
  category: CertCategory;
  subtype: string | null;
  pointCap: number | null;
  quantity: number;
  issuedAt: Date | null;
  expiresAt: Date | null;
  /** the whole row's value */
  valueCents: number | null;
  restrictions: string | null;
  status: CertStatus;
  notes: string | null;
}

export interface ParsedStatus extends RowRef {
  program: string;
  kind: StatusKind;
  level: string;
  earnedAt: Date | null;
  expiresAt: Date | null;
  lifetime: boolean;
  progress: number;
  required: number;
  metric: string | null;
  valueCents: number;
  benefits: string[];
}

export interface ParsedCashback extends RowRef {
  merchant: string;
  balanceCents: number;
  pendingCents: number;
  lifetimeCents: number | null;
  expiresAt: Date | null;
  /** from a Loyalty_Programs row whose Account Number was a sign-in e-mail */
  emailInAccount?: boolean;
}

export interface ParsedLoyaltyWorkbook {
  programs: ParsedProgram[];
  certificates: ParsedCertificate[];
  credits: ParsedCredit[];
  statuses: ParsedStatus[];
  cashback: ParsedCashback[];
  trips: ParsedTrip[];
  issues: ImportIssue[];
  /** every owner named, in order of first appearance */
  owners: string[];
  sheetsRead: Array<{ name: string; kind: LoyaltySheetKind; rows: number }>;
}

// ───────────── headers ─────────────

type Field =
  | 'sheet' | 'type' | 'program' | 'owner' | 'member' | 'account' | 'tier' | 'balance' | 'cpp' | 'value' | 'updated' | 'expires' | 'statusExpires' | 'active'
  | 'certType' | 'quantity' | 'issued' | 'restrictions' | 'status' | 'notes'
  | 'level' | 'earned' | 'lifetime' | 'progress' | 'benefits'
  | 'merchant' | 'pending' | 'lifetimeEarned'
  | 'lastActivity' | 'expiryRule' | 'cardsNotes' | 'creditType' | 'source' | 'annual' | 'resets'
  | 'expiryMonths' | 'archived' | 'dontExpire' | 'updating' | 'goal'
  | 'tripKind' | 'provider' | 'tripTitle' | 'from' | 'to' | 'origin' | 'destination' | 'confirmation' | 'pointsUsed' | 'cashPaid';

const ALIASES: Record<Field, string[]> = {
  sheet: ['sheet', 'tab', 'record type'],
  type: ['program type', 'type', 'category'],
  program: ['program name', 'program', 'loyalty program'],
  owner: ['account owner', 'owner', 'name', 'person'],
  member: ['household member', 'member', 'relationship'],
  account: ['account number', 'account', 'member number', 'membership number', 'account no', 'account last 4'],
  tier: ['status tier', 'tier', 'status level', 'elite tier'],
  balance: ['points balance', 'balance', 'points', 'miles', 'cash balance'],
  cpp: ['point value cpp', 'point value', 'cpp', 'cents per point', 'value per point'],
  value: ['estimated value', 'value', 'est value', 'estimated value usd'],
  updated: ['last updated', 'updated', 'as of', 'balance date'],
  expires: ['expiration date', 'expires', 'expiry', 'expiry date', 'expiration', 'points expire'],
  statusExpires: ['status expiration', 'status expires', 'tier expiration', 'status expiry'],
  active: ['active', 'is active', 'open'],
  certType: ['certificate type', 'certificate', 'type', 'award'],
  quantity: ['quantity', 'qty', 'count', 'number'],
  issued: ['issue date', 'issued', 'issued on', 'date issued'],
  restrictions: ['restrictions', 'rules', 'terms', 'conditions'],
  status: ['status', 'state'],
  notes: ['notes', 'note', 'comments'],
  level: ['status level', 'level', 'tier', 'status'],
  earned: ['earned date', 'earned', 'earned on', 'qualified'],
  lifetime: ['lifetime status', 'lifetime', 'lifetime elite'],
  progress: ['progress to next level', 'progress', 'progress to next tier', 'qualification progress'],
  benefits: ['benefits', 'perks'],
  merchant: ['merchant', 'site', 'cashback site', 'portal', 'program name', 'program'],
  pending: ['pending', 'pending balance', 'pending cash back'],
  lifetimeEarned: ['lifetime earned', 'lifetime cash back', 'total earned', 'lifetime'],
  lastActivity: ['last activity', 'last activity date', 'activity date'],
  expiryRule: ['expiry rule', 'expiration rule'],
  cardsNotes: ['cards notes', 'cards', 'notes'],
  creditType: ['credit type', 'credit'],
  source: ['source card', 'source', 'card'],
  annual: ['annual value', 'annual value usd', 'annual'],
  resets: ['resets', 'reset', 'resets on'],
  expiryMonths: ['expiry months', 'expiration months', 'months to expiry'],
  archived: ['archived', 'archive'],
  dontExpire: ['don t expire', 'dont expire', 'do not expire', 'never expires'],
  updating: ['updating', 'update mode', 'updates'],
  goal: ['goal points', 'goal', 'points goal'],
  tripKind: ['kind', 'trip kind', 'booking type'],
  provider: ['provider', 'airline hotel or company', 'company', 'airline', 'hotel'],
  tripTitle: ['trip', 'what', 'booking', 'title'],
  from: ['from', 'start', 'start date', 'check in', 'departure', 'departure date'],
  to: ['to', 'end', 'end date', 'check out', 'return', 'return date'],
  origin: ['origin', 'departing from', 'from city'],
  destination: ['destination', 'arriving at', 'to city'],
  confirmation: ['confirmation last 4', 'confirmation', 'conf', 'confirmation number'],
  pointsUsed: ['points used', 'miles used', 'points redeemed'],
  cashPaid: ['cash paid', 'paid', 'cash', 'amount paid'],
};

const LAYOUT: Record<LoyaltySheetKind, { required: Field[]; optional: Field[] }> = {
  PROGRAMS: { required: ['program', 'balance'], optional: ['sheet', 'type', 'owner', 'member', 'account', 'tier', 'cpp', 'value', 'updated', 'expires', 'statusExpires', 'active', 'lastActivity', 'expiryRule', 'cardsNotes', 'expiryMonths', 'archived', 'dontExpire', 'updating', 'goal'] },
  CERTIFICATES: { required: ['certType', 'expires'], optional: ['sheet', 'owner', 'member', 'program', 'quantity', 'issued', 'value', 'restrictions', 'status', 'notes'] },
  CREDITS: { required: ['program', 'creditType'], optional: ['sheet', 'owner', 'member', 'balance', 'expires', 'status', 'source', 'annual', 'resets', 'updated', 'notes'] },
  STATUS: { required: ['program', 'level'], optional: ['sheet', 'owner', 'member', 'earned', 'expires', 'lifetime', 'progress', 'value', 'benefits', 'notes'] },
  CASHBACK: { required: ['merchant', 'balance'], optional: ['sheet', 'owner', 'member', 'pending', 'lifetimeEarned', 'expires', 'value', 'notes'] },
  TRIPS: { required: ['tripTitle', 'from'], optional: ['sheet', 'owner', 'member', 'tripKind', 'provider', 'to', 'origin', 'destination', 'confirmation', 'pointsUsed', 'cashPaid', 'notes'] },
};

type Cols = Partial<Record<Field, number>>;

/** The header row and the column of each field, or null when the required columns are not there. */
export function findLoyaltyHeader(rows: Cell[][], kind: LoyaltySheetKind, scanRows = 25): { row: number; cols: Cols } | null {
  const { required, optional } = LAYOUT[kind];
  for (let r = 0; r < Math.min(rows.length, scanRows); r++) {
    const cells = (rows[r] ?? []).map(norm);
    const cols: Cols = {};
    const taken = new Set<number>();
    // required first, so a generic alias ("type") cannot steal a column a required field needs
    for (const f of [...required, ...optional]) {
      for (const alias of ALIASES[f]) {
        const idx = cells.findIndex((c, i) => c === alias && !taken.has(i));
        if (idx >= 0) {
          cols[f] = idx;
          taken.add(idx);
          break;
        }
      }
    }
    if (required.every((f) => cols[f] !== undefined)) return { row: r, cols };
  }
  return null;
}

/** Which tracker sheet a sheet name means, if the name says. */
export function sheetKindByName(name: string): LoyaltySheetKind | null {
  const n = norm(name);
  if (/^(trips?|bookings?|itinerar(y|ies)|trips and bookings)$/.test(n)) return 'TRIPS';
  if (/certificat|free night|companion/.test(n)) return 'CERTIFICATES';
  if (/^(travel )?credits?$|travel credit/.test(n)) return 'CREDITS';
  if (/elite|status/.test(n)) return 'STATUS';
  if (/cash ?back|portal/.test(n)) return 'CASHBACK';
  if (/loyalty|program|points|balance|membership/.test(n)) return 'PROGRAMS';
  return null;
}

// ───────────── cell helpers ─────────────

const text = (v: Cell): string | null => {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  return s === '' ? null : s;
};
const at = (row: Cell[], cols: Cols, f: Field): Cell => (cols[f] === undefined ? null : row[cols[f] as number]);
const dateOf = (v: Cell): Date | null => parseOpenDate(v)?.date ?? null;
const isBlank = (row: Cell[]) => row.every((c) => text(c) == null);

/** "125,000" / 125000 / "125k" → 125000. Null when blank or not a number. */
/** The Updating column: Background, Manual only or Don't update (null when blank or not understood). */
export function updatingOf(v: Cell): 'BACKGROUND' | 'MANUAL' | 'OFF' | null {
  const n = norm(v);
  if (!n) return null;
  if (/don t update|dont update|do not update|never|^off$/.test(n)) return 'OFF';
  if (/manual|on request|by hand/.test(n)) return 'MANUAL';
  if (/background|auto|watch|^on$|yes/.test(n)) return 'BACKGROUND';
  return null;
}

/**
 * The account's own expiry rule from the Expiry Rule text and Expiry Months. Months alone mean months without
 * activity (the sheet works out Expiration Date from Last Activity + Expiry Months). Null when nothing usable.
 */
export function expiryRuleOf(ruleCell: Cell, monthsCell: Cell): { type: 'NEVER' | 'ACTIVITY' | 'FIXED' | 'WHILE_CARD_OPEN'; months: number | null } | null {
  const t = norm(ruleCell);
  const fromCell = parsePoints(monthsCell);
  const inText = /(\d{1,3})\s*(month|year)s?/.exec(t);
  const months = fromCell != null && fromCell >= 1 && fromCell <= 240 ? fromCell : inText ? Math.min(240, Number(inText[1]) * (inText[2] === 'year' ? 12 : 1)) || null : null;
  if (/never|no expir|don t expire|do not expire/.test(t)) return { type: 'NEVER', months: null };
  if (/card/.test(t) && /open/.test(t)) return { type: 'WHILE_CARD_OPEN', months: null };
  if (/fixed|after earn|from earn|of earn|after they are earned/.test(t)) return months ? { type: 'FIXED', months } : null;
  if (/activity|inactiv/.test(t) || (!t && months)) return months ? { type: 'ACTIVITY', months } : null;
  return null;
}

export function parsePoints(v: Cell): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v) : null;
  const s = String(v).trim().toLowerCase().replace(/,/g, '');
  const m = /^(-?\d+(?:\.\d+)?)\s*(k|m)?\b/.exec(s.replace(/^\$/, ''));
  if (!m) return null;
  const mult = m[2] === 'k' ? 1_000 : m[2] === 'm' ? 1_000_000 : 1;
  return Math.round(Number(m[1]) * mult);
}

/** "1.5", "1.5¢", "1.5 cpp", "$0.015" → cents per point. */
export function parseCpp(v: Cell): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? (v < 0.1 ? v * 100 : v) : null;
  const s = String(v).trim().toLowerCase();
  const dollars = /^\$\s*(\d*\.?\d+)/.exec(s);
  if (dollars) return Number(dollars[1]) * 100;
  const m = /(\d*\.?\d+)/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return n < 0.1 && !/¢|cent|cpp/.test(s) ? n * 100 : n;
}

const YES = /^(y|yes|true|1|active|open|x|✓|✔)$/i;
const NO = /^(n|no|false|0|inactive|closed|cancell?ed)$/i;
export function parseBool(v: Cell, fallback: boolean): boolean {
  if (typeof v === 'boolean') return v;
  const t = text(v);
  if (t == null) return fallback;
  if (YES.test(t)) return true;
  if (NO.test(t)) return false;
  return fallback;
}

export function relationshipOf(v: string | null): Relationship | null {
  if (!v) return null;
  const n = norm(v);
  if (/^(me|myself|self|mine|primary)$/.test(n)) return 'SELF';
  if (/\b(spouse|wife|husband)\b/.test(n)) return 'SPOUSE';
  if (/\bbusiness partner\b/.test(n)) return 'BUSINESS_PARTNER';
  if (/\bpartner\b/.test(n)) return 'PARTNER';
  if (/\b(child|son|daughter|kid)s?\b/.test(n)) return 'CHILD';
  if (/\b(parent|mother|father|mom|dad)\b/.test(n)) return 'PARENT';
  // the Household Member list's own "Other" (a name is never just "Other")
  if (n === 'other') return 'OTHER';
  return null;
}

export function programTypeOf(v: Cell): ProgramType | null {
  const t = text(v);
  if (!t) return null;
  const n = norm(t);
  const exact = PROGRAM_TYPES.find((p) => norm(p.label) === n);
  if (exact) return exact.type;
  if (/airline|air|flight|miles/.test(n)) return 'AIRLINE';
  if (/hotel|resort/.test(n)) return 'HOTEL';
  if (/card|bank|transferable/.test(n)) return 'CARD_REWARDS';
  if (/cash ?back/.test(n)) return 'CASHBACK';
  if (/merchant|retail|store|pharmacy|grocery|coffee/.test(n)) return 'MERCHANT';
  if (/dining|restaurant/.test(n)) return 'DINING';
  if (/cruise/.test(n)) return 'CRUISE';
  if (/rental|car/.test(n)) return 'RENTAL_CAR';
  if (/shopping|portal/.test(n)) return 'SHOPPING';
  if (/gas|fuel/.test(n)) return 'GAS';
  if (/entertainment|movie|theat/.test(n)) return 'ENTERTAINMENT';
  if (/membership|trusted traveler/.test(n)) return 'MEMBERSHIP';
  return 'OTHER';
}

export type MembershipKind = 'CLEAR' | 'TSA_PRECHECK' | 'GLOBAL_ENTRY' | 'NEXUS' | 'SENTRI' | 'PASSPORT' | 'PRIORITY_PASS' | 'DRAGONPASS' | 'AIRLINE_CLUB' | 'HOTEL' | 'OTHER';

/** The memberships a name says outright, whatever its Program Type (Global Entry under "Other" is still Global Entry). */
const NAMED_MEMBERSHIPS: Array<[RegExp, MembershipKind]> = [
  [/\bglobal entry\b/, 'GLOBAL_ENTRY'],
  [/\btsa ?pre ?check\b|\bprecheck\b/, 'TSA_PRECHECK'],
  [/\bnexus\b/, 'NEXUS'],
  [/\bsentri\b/, 'SENTRI'],
  [/\bpassport\b/, 'PASSPORT'],
  [/^clear\b|\bclear plus\b/, 'CLEAR'],
  [/\bpriority pass\b/, 'PRIORITY_PASS'],
  [/\bdragon ?pass\b/, 'DRAGONPASS'],
];

/**
 * The membership kind of a Loyalty_Programs row, or null when the row is a points account. A row is a membership when
 * its Program Type is Membership (an unknown name is Other: a club or lounge is an airline club, a hotel name is a hotel
 * membership), or when its type is Other or blank and its name is one of the programs above.
 */
export function membershipKindOf(name: string, type: ProgramType | null): MembershipKind | null {
  // a row typed as a points program (Airline, Dining…) stays one, whatever its name
  if (type && type !== 'MEMBERSHIP' && type !== 'OTHER') return null;
  const n = norm(name);
  const named = NAMED_MEMBERSHIPS.find(([re]) => re.test(n))?.[1];
  if (named) return named;
  if (type !== 'MEMBERSHIP') return null;
  if (/\b(club|lounge|admirals|centurion)\b/.test(n)) return 'AIRLINE_CLUB';
  if (/\b(hotel|resort|inn)\b/.test(n)) return 'HOTEL';
  return 'OTHER';
}

/** a membership in the file: its person, kind and name */
export const membershipKey = (m: { owner: string; kind: string; name: string }) => `${norm(m.owner)}|${m.kind}|${norm(m.name)}`;

export function certCategoryOf(name: string): CertCategory {
  const n = norm(name);
  if (/companion/.test(n)) return 'COMPANION';
  if (/upgrade|suite/.test(n)) return 'UPGRADE';
  if (/free night|anniversary night|night award|night reward|night cert|\bcat(egory)? \d|\bfna\b|\bfnc\b/.test(n)) return 'FREE_NIGHT';
  if (/travel ?bank|travel credit|voucher|future flight|flight credit|e ?credit|credit/.test(n)) return 'TRAVEL_CREDIT';
  return 'OTHER';
}

/** "Marriott Free Night Award 35K" → 35000; "Hyatt Cat 1-4" → null (a category cap, kept as the subtype). */
export function pointCapOf(name: string): number | null {
  const m = /\b(\d{2,3})\s*k\b/i.exec(name);
  return m ? Number(m[1]) * 1000 : null;
}
export function certSubtypeOf(name: string): string | null {
  const m = /\bcat(?:egory)?\.?\s*(\d(?:\s*[-–]\s*\d)?)/i.exec(name);
  return m ? `Category ${m[1].replace(/\s+/g, '')}` : null;
}

export function certStatusOf(v: Cell): { status: CertStatus; known: boolean } {
  const t = norm(text(v) ?? '');
  if (!t) return { status: 'AVAILABLE', known: true };
  const hit = CERT_STATUSES.find((s) => t === s.toLowerCase() || t.startsWith(s.toLowerCase()));
  if (hit) return { status: hit, known: true };
  if (/^(unused|active|open|valid)$/.test(t)) return { status: 'AVAILABLE', known: true };
  if (/^(booked|held|on hold|planned)$/.test(t)) return { status: 'RESERVED', known: true };
  if (/^(redeemed|done|spent)$/.test(t)) return { status: 'USED', known: true };
  return { status: 'AVAILABLE', known: false };
}

const AIRLINE_RE = /airline|airways|air lines|aadvantage|mileageplus|skymiles|rapid rewards|southwest|truebluet?|jetblue|alaska|mileage plan|aeroplan|avios|flying|krisflyer|skywards|hawaiian|delta|united|american/i;
const HOTEL_RE = /hotel|hilton|marriott|bonvoy|hyatt|ihg|wyndham|choice|best western|accor|globalist|explorist|titanium/i;
const RENTAL_RE = /hertz|national|avis|enterprise|sixt|budget|emerald|presidents? (circle|club)|rental/i;
const CRUISE_RE = /cruise|royal caribbean|carnival|norwegian|celebrity|princess/i;
export function statusKindOf(program: string, level: string): StatusKind {
  const s = `${program} ${level}`;
  if (RENTAL_RE.test(s)) return 'RENTAL_CAR';
  if (CRUISE_RE.test(s)) return 'CRUISE';
  if (HOTEL_RE.test(s)) return 'HOTEL';
  if (AIRLINE_RE.test(s)) return 'AIRLINE';
  return 'CARD';
}

/** "45/60 nights" → progress 45 of 60 (nights); "75%" → 75 of 100 (percent); "30,000 of 50,000 PQP" likewise. */
export function parseProgress(v: Cell): { progress: number; required: number; metric: string | null } | null {
  const t = text(v);
  if (!t) return null;
  const s = t.replace(/,/g, '');
  const pct = /^(\d+(?:\.\d+)?)\s*%$/.exec(s);
  if (pct) return { progress: Math.round(Number(pct[1])), required: 100, metric: 'percent' };
  if (typeof v === 'number' && v > 0 && v <= 1) return { progress: Math.round(v * 100), required: 100, metric: 'percent' };
  const frac = /(\d+(?:\.\d+)?)\s*(?:\/|of|out of)\s*(\d+(?:\.\d+)?)\s*([a-z][a-z ]*)?/i.exec(s);
  if (frac) return { progress: Math.round(Number(frac[1])), required: Math.round(Number(frac[2])), metric: frac[3]?.trim().toLowerCase() || null };
  return null;
}

/** A sign-in e-mail typed where the account number goes: not an account number, and never kept. */
export const isEmailLike = (v: Cell) => typeof v === 'string' && /\S@\S+\.\S/.test(v);

/**
 * Keep only the last 4 characters of an account number, as written ("987654321z" → "321z"). A sign-in e-mail in the
 * account number column is not an account number: nothing is kept.
 */
export function accountLast4(v: Cell): string | null {
  const t = text(typeof v === 'number' ? String(Math.trunc(v)) : v);
  if (!t || isEmailLike(t)) return null;
  const clean = t.replace(/[^a-z0-9]/gi, '');
  return clean ? clean.slice(-4) : null;
}

// ───────────── sheet parsers ─────────────

interface Ctx {
  sheet: string;
  issues: ImportIssue[];
  defaultOwner: string;
}
const issue = (c: Ctx, row: number, message: string, severity: 'ERROR' | 'WARNING' = 'ERROR') => c.issues.push({ sheet: c.sheet, row, message, severity });

function owner(row: Cell[], cols: Cols, c: Ctx): { owner: string; relationship: Relationship | null } {
  const o = text(at(row, cols, 'owner'));
  const m = text(at(row, cols, 'member'));
  // "Household Member" may hold a name or a relationship ("Spouse"); "Account Owner" likewise
  const name = [m, o].find((x) => x && !relationshipOf(x)) ?? m ?? o ?? c.defaultOwner;
  const relationship = relationshipOf(m) ?? relationshipOf(o);
  return { owner: name.slice(0, 40), relationship };
}

function dateCell(row: Cell[], cols: Cols, f: Field, c: Ctx, r: number, label: string): Date | null {
  const v = at(row, cols, f);
  if (text(v) == null) return null;
  const d = dateOf(v);
  if (!d) issue(c, r, `${label} "${text(v)}" is not a date; it was left out`, 'WARNING');
  return d;
}

const MAX_POINTS = 1_000_000_000;

function parsePrograms(rows: Cell[][], start: number, cols: Cols, c: Ctx): ParsedProgram[] {
  const out: ParsedProgram[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const r = i + 1;
    if (isBlank(row)) continue;
    const name = text(at(row, cols, 'program'));
    if (!name) {
      // a template row (formulas, defaults) is not a row; a balance with no program is worth a word
      if (parsePoints(at(row, cols, 'balance'))) issue(c, r, 'A balance without a program name was skipped', 'WARNING');
      continue;
    }
    const type = programTypeOf(at(row, cols, 'type')) ?? 'OTHER';
    const rawBalance = at(row, cols, 'balance');
    const cashText = typeof rawBalance === 'string' && /\$/.test(rawBalance);
    let balance = cashText ? parseMoney(rawBalance) : parsePoints(rawBalance);
    if (text(rawBalance) == null) balance = 0;
    if (balance == null) {
      issue(c, r, `Points balance "${text(rawBalance)}" is not a number`);
      continue;
    }
    if (balance < 0) {
      issue(c, r, 'Points balance cannot be negative');
      continue;
    }
    if (balance > MAX_POINTS) {
      issue(c, r, 'Points balance is too large');
      continue;
    }
    const rule = expiryRuleOf(at(row, cols, 'expiryRule'), at(row, cols, 'expiryMonths'));
    const cpp = parseCpp(at(row, cols, 'cpp'));
    if (cpp != null && cpp > 100) issue(c, r, `Point value ${cpp}¢ looks wrong (over 100¢); it was ignored`, 'WARNING');
    out.push({
      sheet: c.sheet,
      rowNumber: r,
      ...owner(row, cols, c),
      type,
      programName: name.slice(0, 80),
      accountLast4: accountLast4(at(row, cols, 'account')),
      ...(isEmailLike(text(at(row, cols, 'account'))) && { emailInAccount: true }),
      statusLevel: text(at(row, cols, 'tier'))?.slice(0, 60) ?? null,
      balance,
      cashCents: text(rawBalance) == null ? 0 : parseMoney(rawBalance),
      centsPerPoint: cashText ? 1 : cpp != null && cpp <= 100 ? cpp : null,
      estimatedValueCents: parseMoney(at(row, cols, 'value')),
      lastUpdated: dateCell(row, cols, 'updated', c, r, 'Last updated'),
      expiresAt: dateCell(row, cols, 'expires', c, r, 'Expiration date'),
      statusExpiresAt: dateCell(row, cols, 'statusExpires', c, r, 'Status expiration'),
      active: parseBool(at(row, cols, 'active'), true),
      lastActivityAt: dateCell(row, cols, 'lastActivity', c, r, 'Last activity'),
      // an Expiry Rule PointWise understands becomes the account's rule, not a note
      notes: [rule ? null : text(at(row, cols, 'expiryRule')), text(at(row, cols, 'cardsNotes'))].filter(Boolean).join(' · ').slice(0, 500) || null,
      archived: text(at(row, cols, 'archived')) == null ? null : parseBool(at(row, cols, 'archived'), false),
      doNotExpire: text(at(row, cols, 'dontExpire')) == null ? null : parseBool(at(row, cols, 'dontExpire'), false),
      updating: updatingOf(at(row, cols, 'updating')),
      goalPoints: parsePoints(at(row, cols, 'goal')),
      expiryRule: rule,
    });
  }
  return out;
}

function parseCertificates(rows: Cell[][], start: number, cols: Cols, c: Ctx): ParsedCertificate[] {
  const out: ParsedCertificate[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const r = i + 1;
    if (isBlank(row)) continue;
    const name = text(at(row, cols, 'certType'));
    if (!name) {
      if (text(at(row, cols, 'program'))) issue(c, r, 'Certificate type is missing');
      continue;
    }
    const program = text(at(row, cols, 'program')) ?? name;
    const qtyCell = at(row, cols, 'quantity');
    const quantity = text(qtyCell) == null ? 1 : parsePoints(qtyCell);
    // 0 is "none held yet" (a card's yearly night not issued): the row is listed as skipped, not refused
    if (quantity == null || quantity < 0 || quantity > 99) {
      issue(c, r, `Quantity "${text(qtyCell)}" must be a whole number from 0 to 99`);
      continue;
    }
    const issuedAt = dateCell(row, cols, 'issued', c, r, 'Issue date');
    const expiresAt = dateCell(row, cols, 'expires', c, r, 'Expiration date');
    if (issuedAt && expiresAt && expiresAt < issuedAt) {
      issue(c, r, 'Expiration date is before the issue date');
      continue;
    }
    const st = certStatusOf(at(row, cols, 'status'));
    if (!st.known) issue(c, r, `Status "${text(at(row, cols, 'status'))}" is not one of Available, Reserved, Used, Expired; Available was used`, 'WARNING');
    const valueCents = parseMoney(at(row, cols, 'value'));
    if (valueCents != null && valueCents < 0) {
      issue(c, r, 'Estimated value cannot be negative');
      continue;
    }
    out.push({
      sheet: c.sheet,
      rowNumber: r,
      ...owner(row, cols, c),
      program: program.slice(0, 80),
      name: name.slice(0, 120),
      category: certCategoryOf(name),
      subtype: certSubtypeOf(name),
      pointCap: pointCapOf(name),
      quantity,
      issuedAt,
      expiresAt,
      valueCents,
      restrictions: text(at(row, cols, 'restrictions'))?.slice(0, 500) ?? null,
      status: st.status,
      notes: text(at(row, cols, 'notes'))?.slice(0, 300) ?? null,
    });
  }
  return out;
}

function parseStatuses(rows: Cell[][], start: number, cols: Cols, c: Ctx): ParsedStatus[] {
  const out: ParsedStatus[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const r = i + 1;
    if (isBlank(row)) continue;
    const program = text(at(row, cols, 'program'));
    const level = text(at(row, cols, 'level'));
    if (!program || !level) {
      if (program || level) issue(c, r, !program ? 'Program is missing' : 'Status level is missing');
      continue;
    }
    const pr = parseProgress(at(row, cols, 'progress'));
    if (text(at(row, cols, 'progress')) != null && !pr) issue(c, r, `Progress "${text(at(row, cols, 'progress'))}" was not understood (use "45/60 nights" or "75%")`, 'WARNING');
    const lifetime = parseBool(at(row, cols, 'lifetime'), false);
    out.push({
      sheet: c.sheet,
      rowNumber: r,
      ...owner(row, cols, c),
      program: program.slice(0, 80),
      kind: statusKindOf(program, level),
      level: level.slice(0, 60),
      earnedAt: dateCell(row, cols, 'earned', c, r, 'Earned date'),
      expiresAt: lifetime ? null : dateCell(row, cols, 'expires', c, r, 'Expiration date'),
      lifetime,
      progress: pr?.progress ?? 0,
      required: pr?.required ?? 0,
      metric: pr?.metric ?? null,
      valueCents: Math.max(0, parseMoney(at(row, cols, 'value')) ?? 0),
      benefits: (text(at(row, cols, 'benefits')) ?? '')
        .split(/[;\n,•]/)
        .map((b) => b.trim())
        .filter(Boolean)
        .slice(0, 30)
        .map((b) => b.slice(0, 120)),
    });
  }
  return out;
}

function parseCashback(rows: Cell[][], start: number, cols: Cols, c: Ctx): ParsedCashback[] {
  const out: ParsedCashback[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const r = i + 1;
    if (isBlank(row)) continue;
    const merchant = text(at(row, cols, 'merchant'));
    if (!merchant) {
      if (parseMoney(at(row, cols, 'balance'))) issue(c, r, 'A balance without a merchant was skipped', 'WARNING');
      continue;
    }
    const bal = text(at(row, cols, 'balance')) == null ? 0 : parseMoney(at(row, cols, 'balance'));
    if (bal == null || bal < 0) {
      issue(c, r, `Balance "${text(at(row, cols, 'balance'))}" must be an amount of money, not negative`);
      continue;
    }
    out.push({
      sheet: c.sheet,
      rowNumber: r,
      ...owner(row, cols, c),
      merchant: merchant.slice(0, 80),
      balanceCents: bal,
      pendingCents: Math.max(0, parseMoney(at(row, cols, 'pending')) ?? 0),
      lifetimeCents: parseMoney(at(row, cols, 'lifetimeEarned')),
      expiresAt: dateCell(row, cols, 'expires', c, r, 'Expiration date'),
    });
  }
  return out;
}

function parseCredits(rows: Cell[][], start: number, cols: Cols, c: Ctx): ParsedCredit[] {
  const out: ParsedCredit[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const r = i + 1;
    if (isBlank(row)) continue;
    const program = text(at(row, cols, 'program'));
    const creditType = text(at(row, cols, 'creditType'));
    if (!program || !creditType) {
      if (program || creditType) issue(c, r, !program ? 'Program is missing' : 'Credit type is missing');
      continue;
    }
    const balCell = at(row, cols, 'balance');
    const balanceCents = text(balCell) == null ? null : parseMoney(balCell);
    if (text(balCell) != null && (balanceCents == null || balanceCents < 0)) {
      issue(c, r, `Balance "${text(balCell)}" must be an amount of money, not negative`);
      continue;
    }
    const st = certStatusOf(at(row, cols, 'status'));
    if (!st.known) issue(c, r, `Status "${text(at(row, cols, 'status'))}" is not one of Available, Reserved, Used, Expired; Available was used`, 'WARNING');
    const annual = parseMoney(at(row, cols, 'annual'));
    out.push({
      sheet: c.sheet,
      rowNumber: r,
      ...owner(row, cols, c),
      program: program.slice(0, 80),
      creditType: creditType.slice(0, 120),
      source: text(at(row, cols, 'source'))?.slice(0, 60) ?? null,
      balanceCents,
      annualCents: annual != null && annual >= 0 ? annual : null,
      expiresAt: dateCell(row, cols, 'expires', c, r, 'Expiration date'),
      status: st.status,
      resets: text(at(row, cols, 'resets'))?.slice(0, 120) ?? null,
      lastUpdated: dateCell(row, cols, 'updated', c, r, 'Last updated'),
      notes: text(at(row, cols, 'notes'))?.slice(0, 300) ?? null,
    });
  }
  return out;
}

/** The Trips sheet: one row per trip; a row without a start date or a title is reported and skipped. */
function parseTrips(rows: Cell[][], start: number, cols: Cols, c: Ctx): ParsedTrip[] {
  const out: ParsedTrip[] = [];
  const KINDS: Array<[RegExp, ParsedTrip['kind']]> = [[/flight|air|plane/, 'FLIGHT'], [/hotel|stay|room|resort/, 'HOTEL'], [/car|rental/, 'CAR'], [/train|rail/, 'TRAIN'], [/cruise|ship/, 'CRUISE']];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const r = i + 1;
    if (isBlank(row)) continue;
    const title = text(at(row, cols, 'tripTitle'));
    const startAt = dateCell(row, cols, 'from', c, r, 'From');
    if (!title || !startAt) {
      if (title || startAt) issue(c, r, 'A trip needs both what it is and its start date; the row was skipped', 'WARNING');
      continue;
    }
    const endAt = dateCell(row, cols, 'to', c, r, 'To');
    const k = norm(at(row, cols, 'tripKind'));
    const conf = text(at(row, cols, 'confirmation'))?.replace(/[^A-Za-z0-9]/g, '').toUpperCase() ?? '';
    out.push({
      sheet: c.sheet,
      rowNumber: r,
      ...owner(row, cols, c),
      kind: KINDS.find(([re]) => re.test(k))?.[1] ?? 'OTHER',
      provider: (text(at(row, cols, 'provider')) ?? title).slice(0, 80),
      title: title.slice(0, 160),
      startAt,
      endAt: endAt && endAt.getTime() >= startAt.getTime() ? endAt : null,
      origin: text(at(row, cols, 'origin'))?.slice(0, 80) ?? null,
      destination: text(at(row, cols, 'destination'))?.slice(0, 80) ?? null,
      confirmationLast4: conf ? conf.slice(-4) : null,
      pointsUsed: parsePoints(at(row, cols, 'pointsUsed')),
      cashCents: parseMoney(at(row, cols, 'cashPaid')),
      notes: text(at(row, cols, 'notes'))?.slice(0, 500) ?? null,
    });
  }
  return out;
}

const PARSERS = { PROGRAMS: parsePrograms, CERTIFICATES: parseCertificates, CREDITS: parseCredits, STATUS: parseStatuses, CASHBACK: parseCashback, TRIPS: parseTrips } as const;
/** on a tie the programs sheet wins: a cash-back site listed there still becomes a cash-back balance */
const ORDER: LoyaltySheetKind[] = ['PROGRAMS', 'CERTIFICATES', 'CREDITS', 'STATUS', 'CASHBACK', 'TRIPS'];
export const SHEET_LABEL: Record<LoyaltySheetKind, string> = { PROGRAMS: 'Loyalty_Programs', CERTIFICATES: 'Certificates', CREDITS: 'Credits', STATUS: 'Elite Status', CASHBACK: 'Cashback', TRIPS: 'Trips' };
/** The tracker's own summary and lookup tabs: read by nobody, reported by nobody. */
export const HELPER_SHEETS = ['Summary', 'Expiration Dashboard', 'Dropdown options', 'Dependent lists'] as const;
const isHelperSheet = (name: string) => HELPER_SHEETS.some((h) => norm(h) === norm(name)) || /^(readme|read me|instructions?|how to( use)?|about)$/.test(norm(name));

/**
 * Which tracker sheet this is. A sheet named for one ("Certificates") is read as that one when its columns fit;
 * otherwise (a single Google Sheet tab, a CSV) the kind whose columns match the most headers wins, so a programs sheet
 * with a "Status Tier" column is not taken for the Elite Status sheet.
 */
export function sheetKind(sheet: Sheet): LoyaltySheetKind | null {
  const byName = sheetKindByName(sheet.name);
  if (byName && findLoyaltyHeader(sheet.rows, byName)) return byName;
  let best: { kind: LoyaltySheetKind; cols: number } | null = null;
  for (const kind of ORDER) {
    const h = findLoyaltyHeader(sheet.rows, kind);
    const cols = h ? Object.keys(h.cols).length : 0;
    if (h && (!best || cols > best.cols)) best = { kind, cols };
  }
  return best?.kind ?? null;
}

/** A combined CSV: split it by its "Sheet" column into one sheet per tracker sheet. */
function splitCombined(sheet: Sheet): Sheet[] | null {
  for (let r = 0; r < Math.min(sheet.rows.length, 25); r++) {
    const cells = (sheet.rows[r] ?? []).map(norm);
    const idx = cells.findIndex((c) => ALIASES.sheet.includes(c));
    if (idx < 0) continue;
    const groups = new Map<string, Cell[][]>();
    for (let i = r + 1; i < sheet.rows.length; i++) {
      const row = sheet.rows[i] ?? [];
      const name = text(row[idx]);
      if (!name) continue;
      const g = groups.get(name) ?? Array.from({ length: r + 1 }, (_, k) => (k === r ? sheet.rows[r] : []));
      // keep the original row numbers so issues point at the right line of the file
      g[i] = row;
      groups.set(name, g);
    }
    return [...groups.entries()].map(([name, rows]) => ({ name, rows: Array.from({ length: rows.length }, (_, k) => rows[k] ?? []) }));
  }
  return null;
}

/** Parse every tracker sheet found in a workbook or CSV. Sheets that are none of the four are listed as skipped. */
export function parseLoyaltyWorkbook(input: Sheet[], defaultOwner = 'Me'): ParsedLoyaltyWorkbook {
  // helper tabs first: "Dependent lists" has a Program and a Credit Type column, and is not data
  const sheets = input.filter((s) => !isHelperSheet(s.name)).flatMap((s) => splitCombined(s) ?? [s]);
  const out: ParsedLoyaltyWorkbook = { programs: [], certificates: [], credits: [], statuses: [], cashback: [], trips: [], issues: [], owners: [], sheetsRead: [] };
  for (const sheet of sheets) {
    const kind = sheetKind(sheet);
    let done = false;
    if (kind) {
      const h = findLoyaltyHeader(sheet.rows, kind) as { row: number; cols: Cols };
      const c: Ctx = { sheet: sheet.name, issues: out.issues, defaultOwner };
      const rows = PARSERS[kind](sheet.rows, h.row + 1, h.cols, c);
      if (kind === 'PROGRAMS') out.programs.push(...(rows as ParsedProgram[]));
      if (kind === 'CERTIFICATES') out.certificates.push(...(rows as ParsedCertificate[]));
      if (kind === 'CREDITS') out.credits.push(...(rows as ParsedCredit[]));
      if (kind === 'STATUS') out.statuses.push(...(rows as ParsedStatus[]));
      if (kind === 'CASHBACK') out.cashback.push(...(rows as ParsedCashback[]));
      if (kind === 'TRIPS') out.trips.push(...(rows as ParsedTrip[]));
      out.sheetsRead.push({ name: sheet.name, kind, rows: rows.length });
      done = true;
    }
    if (!done) out.issues.push({ sheet: sheet.name, row: 1, message: `This sheet is not one of the tracker's tabs (${Object.values(SHEET_LABEL).join(', ')}); it was skipped`, severity: 'WARNING' });
  }
  if (!out.sheetsRead.length && input.length) out.issues.push({ sheet: input[0].name, row: 1, message: `None of the tracker's tabs (${Object.values(SHEET_LABEL).join(', ')}) was found; download the empty tracker to see the columns`, severity: 'ERROR' });
  const seen = new Set<string>();
  for (const r of [...out.programs, ...out.certificates, ...out.credits, ...out.statuses, ...out.cashback, ...out.trips]) {
    if (!seen.has(norm(r.owner))) {
      seen.add(norm(r.owner));
      out.owners.push(r.owner);
    }
  }
  return out;
}

/** Text of a Google Sheet's CSV export or a plain CSV, as sheets. */
export function sheetsFromCsv(name: string, csv: string, maxRows = 5000): Sheet[] {
  return [{ name, rows: parseCsv(csv, maxRows) }];
}

// ───────────── catalog matching ─────────────

export interface CatalogProgram {
  id: string;
  code: string;
  name: string;
  /** LoyaltyKind for programs; 'CURRENCY' for bank points; 'CASHBACK_SITE' for cash-back sites */
  kind: string;
}

/** Names people write for the registry's programs and currencies. */
const NAME_ALIASES: Record<string, string> = {
  aadvantage: 'AA_AADVANTAGE', 'american airlines': 'AA_AADVANTAGE', 'american aadvantage': 'AA_AADVANTAGE',
  mileageplus: 'UA_MILEAGEPLUS', united: 'UA_MILEAGEPLUS', 'united mileageplus': 'UA_MILEAGEPLUS',
  skymiles: 'DL_SKYMILES', delta: 'DL_SKYMILES', 'delta skymiles': 'DL_SKYMILES',
  'rapid rewards': 'WN_RAPIDREWARDS', southwest: 'WN_RAPIDREWARDS',
  trueblue: 'B6_TRUEBLUE', jetblue: 'B6_TRUEBLUE',
  'mileage plan': 'AS_MILEAGEPLAN', alaska: 'AS_MILEAGEPLAN', 'alaska airlines': 'AS_MILEAGEPLAN', 'atmos rewards': 'AS_MILEAGEPLAN',
  hawaiian: 'HA_HAWAIIANMILES', hawaiianmiles: 'HA_HAWAIIANMILES',
  hilton: 'HH_HONORS', 'hilton honors': 'HH_HONORS', marriott: 'MAR_BONVOY', bonvoy: 'MAR_BONVOY', 'marriott bonvoy': 'MAR_BONVOY',
  ihg: 'IHG_ONE', 'ihg one rewards': 'IHG_ONE', 'ihg rewards': 'IHG_ONE', hyatt: 'WOH_HYATT', 'world of hyatt': 'WOH_HYATT',
  wyndham: 'WYN_REWARDS', 'wyndham rewards': 'WYN_REWARDS', choice: 'CHOICE_PRIV', 'choice privileges': 'CHOICE_PRIV',
  'best western': 'BW_REWARDS', 'best western rewards': 'BW_REWARDS',
  'membership rewards': 'AMEX_MR', 'amex membership rewards': 'AMEX_MR', amex: 'AMEX_MR', 'amex mr': 'AMEX_MR',
  'ultimate rewards': 'CHASE_UR', 'chase ultimate rewards': 'CHASE_UR', chase: 'CHASE_UR', 'chase ur': 'CHASE_UR',
  thankyou: 'CITI_TYP', 'thank you': 'CITI_TYP', 'citi thankyou': 'CITI_TYP', 'citi thankyou rewards': 'CITI_TYP', 'thankyou points': 'CITI_TYP', citi: 'CITI_TYP',
  'capital one miles': 'C1_MILES', 'capital one': 'C1_MILES', 'venture miles': 'C1_MILES',
  'wells fargo rewards': 'WF_REWARDS', 'wells fargo': 'WF_REWARDS', bilt: 'BILT_POINTS', 'bilt rewards': 'BILT_POINTS',
  starbucks: 'SBUX_REWARDS', 'starbucks rewards': 'SBUX_REWARDS', walmart: 'WALMART_REWARDS', 'walmart rewards': 'WALMART_REWARDS', 'walmart cash': 'WALMART_REWARDS',
  target: 'TARGET_CIRCLE', 'target circle': 'TARGET_CIRCLE', walgreens: 'WALGREENS_CASH', 'walgreens rewards': 'WALGREENS_CASH', 'mywalgreens': 'WALGREENS_CASH',
  cvs: 'CVS_EXTRACARE', 'cvs extracare': 'CVS_EXTRACARE', extracare: 'CVS_EXTRACARE', kroger: 'KROGER_REWARDS', 'kroger rewards': 'KROGER_REWARDS',
  'shell fuel rewards': 'SHELL_FUEL', shell: 'SHELL_FUEL', bpme: 'BPME_REWARDS', 'bpme rewards': 'BPME_REWARDS', 'paypal rewards': 'PAYPAL_REWARDS',
  hertz: 'HERTZ_GOLD', 'hertz gold plus rewards': 'HERTZ_GOLD', national: 'NATIONAL_EC', 'national emerald club': 'NATIONAL_EC', avis: 'AVIS_PREFERRED', 'avis preferred': 'AVIS_PREFERRED',
};

/** Find a registry program, bank currency or cash-back site for a name. Null means it becomes a custom program. */
export function matchProgram(name: string, type: ProgramType | null, catalog: CatalogProgram[]): { entry: CatalogProgram; score: number } | null {
  const n = norm(name);
  const byCode = new Map(catalog.map((c) => [c.code.toUpperCase(), c]));
  const direct = byCode.get(name.trim().toUpperCase()) ?? byCode.get(NAME_ALIASES[n] ?? '');
  if (direct) return { entry: direct, score: 1 };
  const exact = catalog.find((c) => norm(c.name) === n);
  if (exact) return { entry: exact, score: 1 };
  const wanted = (c: CatalogProgram) =>
    !type ||
    type === 'OTHER' ||
    (type === 'CARD_REWARDS' ? c.kind === 'CURRENCY' : type === 'CASHBACK' || type === 'SHOPPING' ? c.kind === 'CASHBACK_SITE' || c.kind === 'SHOPPING' : c.kind === PROGRAM_TYPES.find((p) => p.type === type)?.kind);
  let best: { entry: CatalogProgram; score: number } | null = null;
  for (const c of catalog.filter(wanted)) {
    const score = Math.max(tokenSimilarity(name, c.name), n.length >= 4 && norm(c.name).startsWith(n) ? 0.6 : 0);
    if (score >= 0.5 && (!best || score > best.score)) best = { entry: c, score };
  }
  return best;
}

// ───────────── duplicates ─────────────

export type RowResult = 'NEW' | 'UPDATE' | 'DUPLICATE' | 'ERROR';

export interface ExistingAccount {
  id: string;
  owner: string;
  programKey: string;
  accountLast4: string | null;
  balance: number;
  statusLevel: string | null;
  expiresAt: Date | null;
}

const sameDay = (a: Date | null, b: Date | null) => (a == null && b == null) || (!!a && !!b && a.toISOString().slice(0, 10) === b.toISOString().slice(0, 10));

/** An imported account against what the member already tracks: the same owner and program (and last 4, when both have them). */
export function classifyAccount(
  p: Pick<ParsedProgram, 'owner' | 'accountLast4' | 'balance' | 'statusLevel' | 'expiresAt'>,
  programKey: string,
  existing: ExistingAccount[],
): { result: RowResult; match: ExistingAccount | null; reason: string } {
  const candidates = existing.filter((e) => norm(e.owner) === norm(p.owner) && e.programKey === programKey);
  const match =
    candidates.find((e) => p.accountLast4 && e.accountLast4 && e.accountLast4.toUpperCase() === p.accountLast4.toUpperCase()) ??
    (candidates.length === 1 && (!p.accountLast4 || !candidates[0].accountLast4) ? candidates[0] : null);
  if (!match) {
    return { result: 'NEW', match: null, reason: candidates.length > 1 ? 'new account (another account of this program has different digits)' : 'new account' };
  }
  const same = match.balance === p.balance && (p.statusLevel == null || norm(p.statusLevel) === norm(match.statusLevel ?? '')) && (p.expiresAt == null || sameDay(p.expiresAt, match.expiresAt));
  return same ? { result: 'DUPLICATE', match, reason: 'already tracked with the same balance' } : { result: 'UPDATE', match, reason: `updates the balance (${match.balance.toLocaleString('en-US')} → ${p.balance.toLocaleString('en-US')})` };
}

/** Rows in one file that describe the same thing twice: the later row is a duplicate of the first. */
export function duplicatesWithin<T extends { rowNumber: number; sheet: string }>(rows: T[], key: (r: T) => string): Map<T, T> {
  const first = new Map<string, T>();
  const dupes = new Map<T, T>();
  for (const r of rows) {
    const k = key(r);
    const f = first.get(k);
    if (f) dupes.set(r, f);
    else first.set(k, r);
  }
  return dupes;
}

/**
 * Which rows are already tracked, one existing record each. A row matches a record with the same key (any of
 * `rowKeys`), the one with the same detail first: two IHG anniversary nights with no date, one from each card, are two
 * certificates when two are tracked, and two new ones when none is; a record whose detail was edited since still
 * matches the one row left for it.
 */
export function alreadyTracked<R, E>(rows: R[], existing: E[], rowKeys: (r: R) => string[], existingKey: (e: E) => string, rowDetail: (r: R) => string, existingDetail: (e: E) => string): Set<R> {
  const pool = new Map<string, E[]>();
  for (const e of existing) pool.set(existingKey(e), [...(pool.get(existingKey(e)) ?? []), e]);
  const found = new Set<R>();
  const take = (r: R, exact: boolean) => {
    for (const k of rowKeys(r)) {
      const list = pool.get(k);
      const i = list ? (exact ? list.findIndex((e) => existingDetail(e) === rowDetail(r)) : list.length ? 0 : -1) : -1;
      if (!list || i < 0) continue;
      list.splice(i, 1);
      found.add(r);
      return;
    }
  };
  for (const r of rows) take(r, true);
  for (const r of rows) if (!found.has(r)) take(r, false);
  return found;
}

/** a certificate: its person, program, type and expiry (a Hilton and a Marriott free night with no date are two) */
export const certKey = (c: Pick<ParsedCertificate, 'owner' | 'program' | 'name' | 'expiresAt'>) => `${norm(c.owner)}|${norm(c.program)}|${norm(c.name)}|${c.expiresAt?.toISOString().slice(0, 10) ?? ''}`;
export const statusKey = (s: Pick<ParsedStatus, 'owner' | 'program' | 'level'>) => `${norm(s.owner)}|${norm(s.program)}|${norm(s.level)}`;
export const cashbackKey = (c: Pick<ParsedCashback, 'owner' | 'merchant'>) => `${norm(c.owner)}|${norm(c.merchant)}`;
/** One account per owner, program (its registry code, so "Amex MR" and "Membership Rewards" are one) and last 4. */
export const programRowKey = (owner: string, programKey: string, last4: string | null) => `${norm(owner)}|${programKey}|${norm(last4 ?? '')}`;
/** Two credits of one type from two cards (TravelBank from two United cards) are two credits. */
export const creditKey = (c: Pick<ParsedCredit, 'owner' | 'program' | 'creditType' | 'source'>) => `${norm(c.owner)}|${norm(c.program)}|${norm(c.creditType)}|${norm(c.source ?? '')}`;

// ───────────── owners ─────────────

export interface HouseholdPerson {
  nickname: string;
  relationship: string | null;
  isPrimary: boolean;
}

/** Relationships a household has one of, so a role word ("Spouse") and that person's name are the same person. */
const ONE_PER_HOUSEHOLD = new Set<Relationship>(['SPOUSE', 'PARTNER']);

export interface ResolvedOwner {
  owner: string;
  relationship: Relationship | null;
  /** a role word that fits more than one person ("Child" in a family with three): the names it could be */
  ambiguous?: string[];
}

/**
 * Who each row belongs to, so "Me", the primary member's name, and the "Account Owner"/"Household Member" pair on
 * Loyalty_Programs all land on the same person:
 * - "Me" (or the primary member's own name) is the primary member.
 * - A role word on its own ("Spouse" on Certificates) is the one person the file names with that role ("Sam" with
 *   Household Member "Spouse" on Loyalty_Programs); failing that, the one household member with that role; failing that,
 *   the word itself (a new member called "Spouse").
 * - A name is the household member of that name; a new name with a one-per-household role (spouse, partner) is the
 *   member who already has that role, when there is exactly one. So is a new name with any other role (a child) when
 *   the file names one person with that role and the household has exactly one.
 * - A role word that fits several people ("Child" when the file or the household has three children) is ambiguous: the
 *   row is refused, naming the people it could be, instead of becoming a new member called "Child".
 */
export function ownerResolver(rows: Array<{ owner: string; relationship: Relationship | null }>, members: HouseholdPerson[]) {
  const primary = members.find((m) => m.isPrimary);
  const isRoleWord = (o: string) => relationshipOf(o) != null;
  const namesByRole = new Map<Relationship, Set<string>>();
  const display = new Map<string, string>();
  for (const r of rows) {
    if (!r.relationship || r.relationship === 'SELF' || r.relationship === 'OTHER' || isRoleWord(r.owner)) continue;
    const set = namesByRole.get(r.relationship) ?? new Set<string>();
    set.add(norm(r.owner));
    display.set(norm(r.owner), r.owner);
    namesByRole.set(r.relationship, set);
  }
  const withRole = (rel: Relationship) => members.filter((m) => m.relationship === rel && !m.isPrimary);
  const byName = (name: string) => members.find((m) => norm(m.nickname) === norm(name));
  const named = (name: string, rel: Relationship | null): string => {
    const hit = byName(name);
    if (hit) return hit.nickname;
    const ms = rel ? withRole(rel) : [];
    // "Other" covers unrelated people, so two of them are never taken for one
    if (rel && rel !== 'OTHER' && ms.length === 1 && (ONE_PER_HOUSEHOLD.has(rel) || namesByRole.get(rel)?.size === 1)) return ms[0].nickname;
    return name;
  };
  return (owner: string, relationship: Relationship | null): ResolvedOwner => {
    const rel = relationship ?? relationshipOf(owner);
    if (primary && (rel === 'SELF' || norm(owner) === norm(primary.nickname))) return { owner: primary.nickname, relationship: 'SELF' };
    if (isRoleWord(owner) && rel) {
      const names = namesByRole.get(rel);
      if (names?.size === 1) return { owner: named(display.get([...names][0]) as string, rel), relationship: rel };
      const ms = withRole(rel);
      if (names && names.size > 1) {
        const all = [...names].map((n) => named(display.get(n) as string, rel));
        return { owner, relationship: rel, ambiguous: [...new Set(all)] };
      }
      if (ms.length === 1) return { owner: ms[0].nickname, relationship: rel };
      if (ms.length > 1) return { owner, relationship: rel, ambiguous: ms.map((m) => m.nickname) };
      return { owner, relationship: rel };
    }
    return { owner: named(owner, rel), relationship: rel };
  };
}

// ───────────── Google Sheets ─────────────

/**
 * A Google Sheets link → the URL of its CSV export. Accepts a sheet link (…/spreadsheets/d/<id>/edit#gid=<gid>) or a
 * "Publish to the web" CSV link (…/spreadsheets/d/e/<pubId>/pub?output=csv). Anything else is refused, so the server
 * only ever fetches from Google's spreadsheet host.
 */
export function googleSheetCsvUrl(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== 'docs.google.com' || u.username || u.password || u.port) return null;
  const pub = /^\/spreadsheets\/d\/e\/([A-Za-z0-9_-]{20,200})\/pub$/.exec(u.pathname);
  if (pub) {
    const gid = u.searchParams.get('gid');
    return `https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gid && /^\d{1,12}$/.test(gid) ? `&gid=${gid}` : ''}`;
  }
  const doc = /^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,200})(?:\/[a-z]*)?\/?$/.exec(u.pathname);
  if (!doc) return null;
  const gid = u.searchParams.get('gid') ?? /gid=(\d{1,12})/.exec(u.hash)?.[1] ?? null;
  return `https://docs.google.com/spreadsheets/d/${doc[1]}/export?format=csv${gid && /^\d{1,12}$/.test(gid) ? `&gid=${gid}` : ''}`;
}
