/**
 * The "Loyalty Membership Tracker" workbook, v5 (docs/loyalty-tracker-spreadsheet.md). Nine tabs:
 *   Summary                totals for Me, Spouse, Children and the household, and per child, from SUMIFS/COUNTIFS
 *   Loyalty_Programs       one row per account (the import reads it)
 *   Certificates           free nights, companion passes, upgrades (the import reads it)
 *   Credits                travel and statement credits with a cash value (the import reads it)
 *   Elite Status           (the import reads it)
 *   Cashback               cash-back sites and cards' cash back (the import reads it)
 *   Expiration Dashboard   recalculates from TODAY() each time the file opens
 *   Dropdown options       the lists behind the drop-downs
 *   Dependent lists        program → tiers, certificate and credit types; owner → household member
 *
 * The empty template and the export are built by the same code, so an exported file can be edited and imported back.
 * Account numbers are written as their last 4 characters only. The template holds no household names: its Account
 * Owner list and its "By child" rows are blank, to be typed in; the export fills them from the member's own household.
 */
import type { Workbook, Worksheet } from 'exceljs';
import { BAND_COLOR } from '../domain/loyalty-expiry-dashboard';
import { PROGRAM_TYPES, RELATIONSHIP_LABELS } from '../domain/loyalty-import';
import * as L from './tracker-lists';

export interface ProgramOut {
  type: string;
  program: string;
  /** "Account Owner": the person's name */
  owner: string;
  /** "Household Member": Me, Spouse, Child… */
  member: string;
  accountLast4: string | null;
  tier: string | null;
  /** blank for a membership (Program Type = Membership) */
  balance: number | null;
  centsPerPoint: number | null;
  lastUpdated: Date | null;
  expiresAt: Date | null;
  statusExpiresAt: Date | null;
  active: boolean;
  lastActivityAt?: Date | null;
  notes?: string | null;
  /** the account's own expiry rule (Expiry Months is filled for an activity rule, so Expiration Date can be worked out) */
  expiryMonths?: number | null;
  expiryRule?: string | null;
  /** the edit form's settings (AwardWallet parity, Phase 5) */
  archived?: boolean;
  doNotExpire?: boolean;
  /** Background, Manual only or Don't update */
  updating?: string | null;
  goalPoints?: number | null;
}
export interface CertificateOut {
  owner: string;
  program: string;
  type: string;
  quantity: number;
  issuedAt: Date | null;
  expiresAt: Date | null;
  valueCents: number;
  restrictions: string | null;
  status: string;
  notes: string | null;
}
export interface CreditOut {
  owner: string;
  program: string;
  type: string;
  balanceCents: number | null;
  expiresAt: Date | null;
  status: string;
  source: string | null;
  annualCents: number | null;
  resets: string | null;
  lastUpdated: Date | null;
  notes: string | null;
}
export interface StatusOut {
  owner: string;
  program: string;
  level: string;
  earnedAt: Date | null;
  expiresAt: Date | null;
  lifetime: boolean;
  progress: string | null;
  valueCents: number;
  benefits: string[];
}
export interface CashbackOut {
  owner: string;
  merchant: string;
  balanceCents: number;
  pendingCents: number;
  lifetimeCents: number;
  expiresAt: Date | null;
}
/** A household member as the file names them: "Alex" / "Me" on Loyalty_Programs, "Me" on the other tabs. */
export interface OwnerOut {
  /** "Account Owner" on Loyalty_Programs */
  name: string;
  /** "Owner" on the other tabs: the role when only one member has it, else the name ("Jo" of three children) */
  label: string;
  /** "Household Member" on Loyalty_Programs: Me, Spouse, Child… */
  role: string;
}
export interface TripOut {
  owner: string;
  kind: string;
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

export interface TrackerData {
  programs: ProgramOut[];
  certificates: CertificateOut[];
  credits?: CreditOut[];
  statuses: StatusOut[];
  cashback: CashbackOut[];
  trips?: TripOut[];
  /** the household, for the Summary columns and the owner drop-downs (the template has none) */
  owners?: OwnerOut[];
}

export const SHEETS = {
  summary: 'Summary',
  programs: 'Loyalty_Programs',
  certificates: 'Certificates',
  credits: 'Credits',
  status: 'Elite Status',
  cashback: 'Cashback',
  trips: 'Trips',
  dashboard: 'Expiration Dashboard',
  dropdowns: 'Dropdown options',
  dependent: 'Dependent lists',
} as const;

export const COLUMNS = {
  programs: ['Program Type', 'Program Name', 'Account Owner', 'Household Member', 'Account Number', 'Status Tier', 'Points Balance', 'Point Value (CPP)', 'Estimated Value', 'Last Updated', 'Expiration Date', 'Status Expiration', 'Active', 'Last Activity', 'Expiry Months', 'Expiry Rule', 'Cards / Notes', 'Credit Balance ($)', 'Total Value (points + credit)', 'Archived', "Don't Expire", 'Updating', 'Goal (points)'],
  certificates: ['Owner', 'Program', 'Certificate Type', 'Quantity', 'Issue Date', 'Expiration Date', 'Estimated Value', 'Restrictions', 'Status', 'Notes'],
  credits: ['Owner', 'Program', 'Credit Type', 'Balance ($)', 'Expiration Date', 'Status', 'Source / Card', 'Annual Value ($)', 'Resets', 'Last Updated', 'Days left', 'Notes'],
  status: ['Owner', 'Program', 'Status Level', 'Earned Date', 'Expiration Date', 'Lifetime Status', 'Progress to Next Level', 'Estimated Value', 'Benefits'],
  cashback: ['Owner', 'Merchant', 'Balance', 'Pending', 'Lifetime Earned', 'Expiration Date'],
  trips: ['Owner', 'Kind', 'Provider', 'Trip', 'From', 'To', 'Origin', 'Destination', 'Confirmation (last 4)', 'Points Used', 'Cash Paid', 'Notes'],
} as const;

/** The Updating column's values (the edit form's Background updating and Don't update). */
export const UPDATING = ['Background', 'Manual only', "Don't update"] as const;

/** Rows each data tab's formulas, formats and drop-downs cover: rows 2–512 on Loyalty_Programs, 2–501 elsewhere. */
const PROGRAM_ROWS = 511;
const ROWS = 500;
const MONEY = '"$"#,##0.00';
const DOLLARS = '$#,##0';
const DATE = 'yyyy-mm-dd';
const HEADER_FILL = '1E3A8A';
const SUMMARY_FILL = '1F4E78';
/** the cells that are the member's to fill */
const INPUT_FILL = 'FFF2CC';
/** the Owner values the template offers (the export adds the household's own) */
const TEMPLATE_OWNER_VALUES = ['Me', 'Spouse', 'Child'];
/** "By child" rows on Summary, at least (the template's are blank, for the children's names) */
const CHILD_ROWS = 3;
/** Summary's "Value by program type" rows, in the order v5 lists them */
const SUMMARY_TYPES = ['Airline', 'Hotel', 'Credit Card Rewards', 'Cashback', 'Shopping Portal', 'Merchant Rewards', 'Dining Program', 'Cruise Line', 'Rental Car', 'Gas Rewards', 'Entertainment Rewards', 'Membership', 'Other'];

const KIND_LABEL: Record<string, string> = {
  AIRLINE: 'Airline', HOTEL: 'Hotel', SHOPPING: 'Shopping Portal', MERCHANT: 'Merchant Rewards', RETAIL: 'Merchant Rewards', DINING: 'Dining Program', CRUISE: 'Cruise Line',
  RENTAL_CAR: 'Rental Car', GAS: 'Gas Rewards', ENTERTAINMENT: 'Entertainment Rewards', CASINO: 'Other', OTHER: 'Other',
};
export const programTypeLabel = (kind: string, isBank: boolean) => (isBank ? 'Credit Card Rewards' : KIND_LABEL[kind] ?? 'Other');

const dd = `'${SHEETS.dropdowns}'`;
const dep = `'${SHEETS.dependent}'`;
const q = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name}'`);
const dollars = (cents: number | null | undefined) => (cents == null ? null : Math.round(cents) / 100);

function header(ws: Worksheet, names: readonly string[], widths: number[], xSplit = 0) {
  ws.addRow([...names]);
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${HEADER_FILL}` } };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.height = 30;
  ws.views = [{ state: 'frozen', xSplit, ySplit: 1, topLeftCell: xSplit ? 'C2' : 'A2' }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: names.length } };
  names.forEach((_, i) => (ws.getColumn(i + 1).width = widths[i] ?? 14));
}

/**
 * Colour a date column by how far away it is: grey expired, red < 30 days, orange 30–90, yellow 90–180, green beyond.
 * `to` extends the same rules over the next columns (Expiration Date and Status Expiration on Loyalty_Programs).
 */
function expiryColours(ws: Worksheet, column: string, last: number, extra = 'TRUE', to = column) {
  const ref = `${column}2`;
  const d = `(${ref}-TODAY())`;
  const fill = (hex: string) => ({ fill: { type: 'pattern' as const, pattern: 'solid' as const, bgColor: { argb: `FF${hex}` } } });
  ws.addConditionalFormatting({
    ref: `${column}2:${to}${last}`,
    rules: [
      { type: 'expression', priority: 1, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<0)`], style: fill(BAND_COLOR.EXPIRED) },
      { type: 'expression', priority: 2, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<30)`], style: fill(BAND_COLOR.RED) },
      { type: 'expression', priority: 3, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<=90)`], style: fill(BAND_COLOR.ORANGE) },
      { type: 'expression', priority: 4, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<=180)`], style: fill(BAND_COLOR.YELLOW) },
      { type: 'expression', priority: 5, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra})`], style: fill(BAND_COLOR.GREEN) },
    ],
  } as never);
}

/** exceljs keeps one validation per range (written as one sqref), but its type definitions do not list it. */
const validations = (ws: Worksheet) => (ws as unknown as { dataValidations: { add(range: string, v: unknown): void } }).dataValidations;

/** A drop-down over a column's data rows. `strict` refuses values not in the list; otherwise any value may be typed. */
function list(ws: Worksheet, column: string, last: number, source: string, strict = false) {
  validations(ws).add(`${column}2:${column}${last}`, {
    type: 'list',
    allowBlank: true,
    formulae: [source],
    showErrorMessage: strict,
    ...(strict && { errorStyle: 'stop', errorTitle: 'Pick from list', error: 'Choose a value from the drop-down.' }),
  } as never);
}

/**
 * A drop-down that depends on another cell in the row: the values listed against it on Dependent lists (the tiers of
 * the program in column B), or the whole list when nothing is listed for it.
 */
function dependent(ws: Worksheet, column: string, last: number, keyCol: string, depKey: string, depVal: string, fallback: string) {
  const keys = `${dep}!$${depKey}$2:$${depKey}$2000`;
  const formula = `IF(COUNTIF(${keys},$${keyCol}2)=0,${fallback},OFFSET(${dep}!$${depVal}$1,MATCH($${keyCol}2,${keys},0),0,COUNTIF(${keys},$${keyCol}2),1))`;
  validations(ws).add(`${column}2:${column}${last}`, { type: 'list', allowBlank: true, formulae: [formula], showErrorMessage: false });
}

function formats(ws: Worksheet, last: number, fmts: Record<string, string>, inputs: string[]) {
  for (const [c, f] of Object.entries(fmts)) ws.getColumn(c).numFmt = f;
  for (const c of inputs) for (let r = 2; r <= last; r++) ws.getCell(`${c}${r}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${INPUT_FILL}` } };
}

const range = (sheet: string, col: string, last: number) => `${q(sheet)}!$${col}$2:$${col}$${last}`;

/** The Dropdown options tab: [header, values] per column, A–N (E blank). */
function dropdownColumns(owners: OwnerOut[]): Array<[string, ReadonlyArray<string | number>]> {
  const labels = RELATIONSHIP_LABELS.map(([, l]) => l);
  const ownerValues = [...new Set([...owners.map((o) => o.label), ...TEMPLATE_OWNER_VALUES])];
  return [
    ['Program Type', PROGRAM_TYPES.map((p) => p.label)],
    ['Certificate Status', ['Available', 'Reserved', 'Used', 'Expired']],
    ['Household Member', labels],
    ['Yes/No', ['Yes', 'No']],
    ['', []],
    ['AccountOwner', owners.map((o) => o.name)],
    ['Owner', ownerValues],
    ['ProgramName', L.programNames],
    ['StatusTier', L.statusTiers],
    ['CPP', L.cpp],
    ['Months', L.months],
    ['CertType', L.certificateTypes],
    ['Merchant', L.cashbackMerchants],
    ['CreditType', L.creditTypes],
  ];
}
/** where each Dropdown options list ends (its last row), so a list grows with the data */
const lastRow = (values: ReadonlyArray<unknown>, min: number) => Math.max(min, values.length + 1);

function fill(wb: Workbook, data: TrackerData) {
  const owners = data.owners ?? [];
  const credits = data.credits ?? [];
  const P = PROGRAM_ROWS + 1; // last row on Loyalty_Programs
  const R = ROWS + 1; // last row elsewhere
  const cols = dropdownColumns(data.owners ?? []);
  const end = Object.fromEntries(cols.map(([, v], i) => [String.fromCharCode(65 + i), v]));
  const ddList = (col: string, min: number) => `${dd}!$${col}$2:$${col}$${lastRow(end[col], min)}`;

  // ── Summary ── (filled in below, once the data tabs exist)
  const sum = wb.addWorksheet(SHEETS.summary);

  // ── Loyalty_Programs ──
  const p = wb.addWorksheet(SHEETS.programs);
  header(p, COLUMNS.programs, [20, 28, 15, 18, 20, 13, 15, 18, 16, 14, 16, 17, 8, 15, 14, 52, 48, 16, 20, 10, 12, 16, 14], 2);
  const creditSum = (n: number) =>
    `IF(OR($B${n}="",$D${n}=""),"",SUMIFS(${range(SHEETS.credits, 'D', R)},${range(SHEETS.credits, 'A', R)},$D${n},${range(SHEETS.credits, 'B', R)},$B${n},${range(SHEETS.credits, 'F', R)},"Available"))`;
  const value = (n: number) => `IF(AND(ISNUMBER(G${n}),ISNUMBER(H${n})),G${n}*H${n}/100,"")`;
  const total = (n: number) => `IF(AND($I${n}="",N($R${n})=0),"",N($I${n})+N($R${n}))`;
  const expiry = (n: number) => `IF(AND(ISNUMBER(N${n}),ISNUMBER(O${n})),EDATE(N${n},O${n}),"")`;
  for (let n = 2; n <= P; n++) {
    const r = data.programs[n - 2];
    const row = p.getRow(n);
    if (r) {
      row.values = [r.type, r.program, r.owner, r.member, r.accountLast4 ? `…${r.accountLast4}` : null, r.tier, r.balance, r.centsPerPoint, null, r.lastUpdated, r.expiresAt, r.statusExpiresAt, r.active ? 'Yes' : 'No', r.lastActivityAt ?? null, r.expiryMonths ?? null, r.expiryRule ?? null, r.notes ?? null];
      p.getCell(`T${n}`).value = r.archived ? 'Yes' : 'No';
      p.getCell(`U${n}`).value = r.doNotExpire ? 'Yes' : 'No';
      p.getCell(`V${n}`).value = r.updating ?? null;
      p.getCell(`W${n}`).value = r.goalPoints ?? null;
      p.getCell(`I${n}`).value = { formula: value(n), result: r.balance != null && r.centsPerPoint != null ? (dollars(r.balance * r.centsPerPoint) ?? 0) : '' } as never;
      if (!r.expiresAt) p.getCell(`K${n}`).value = { formula: expiry(n) } as never;
    } else {
      p.getCell(`I${n}`).value = { formula: value(n) } as never;
      p.getCell(`K${n}`).value = { formula: expiry(n) } as never;
    }
    p.getCell(`R${n}`).value = { formula: creditSum(n) } as never;
    p.getCell(`S${n}`).value = { formula: total(n) } as never;
  }
  // E: digits stay digits (not 1.23E+11) when a number is typed; the file itself only ever gets the last 4
  formats(p, P, { E: '0', G: '#,##0', I: DOLLARS, J: DATE, K: DATE, L: DATE, N: DATE, R: DOLLARS, S: DOLLARS, W: '#,##0' }, ['E', 'G', 'J', 'N', 'T', 'U', 'V', 'W']);
  list(p, 'A', P, ddList('A', 14), true);
  dependent(p, 'B', P, 'A', 'A', 'B', ddList('H', 231));
  // the household's names, once there are some (the template's list is empty until they are typed in)
  list(p, 'C', P, ddList('F', 20), owners.length > 0);
  dependent(p, 'D', P, 'C', 'J', 'K', ddList('C', 8));
  dependent(p, 'F', P, 'B', 'D', 'E', ddList('I', 75));
  list(p, 'H', P, ddList('J', 28));
  list(p, 'M', P, ddList('D', 3), true);
  list(p, 'T', P, ddList('D', 3), true);
  list(p, 'U', P, ddList('D', 3), true);
  list(p, 'V', P, `"${UPDATING.join(',')}"`, true);
  list(p, 'O', P, ddList('K', 20));
  expiryColours(p, 'K', P, 'TRUE', 'L');

  // ── Certificates ──
  const c = wb.addWorksheet(SHEETS.certificates);
  header(c, COLUMNS.certificates, [10, 22, 32, 10, 13, 16, 16, 46, 12, 70]);
  for (const r of data.certificates) c.addRow([r.owner, r.program, r.type, r.quantity, r.issuedAt, r.expiresAt, dollars(r.valueCents), r.restrictions, r.status, r.notes]);
  formats(c, R, { E: DATE, F: DATE, G: DOLLARS }, ['D', 'E', 'F', 'G', 'I']);
  list(c, 'A', R, ddList('G', 20), true);
  list(c, 'B', R, ddList('H', 231));
  dependent(c, 'C', R, 'B', 'G', 'H', ddList('L', 36));
  list(c, 'I', R, ddList('B', 5), true);
  // only unused certificates get a colour
  expiryColours(c, 'F', R, 'OR($I2="Available",$I2="Reserved",$I2="")');

  // ── Credits ──
  const k = wb.addWorksheet(SHEETS.credits);
  header(k, COLUMNS.credits, [10, 26, 30, 13, 16, 12, 28, 16, 20, 14, 10, 60], 2);
  for (let n = 2; n <= R; n++) {
    const r = credits[n - 2];
    if (r) k.getRow(n).values = [r.owner, r.program, r.type, dollars(r.balanceCents), r.expiresAt, r.status, r.source, dollars(r.annualCents), r.resets, r.lastUpdated, null, r.notes];
    k.getCell(`K${n}`).value = { formula: `IF(ISNUMBER(E${n}),E${n}-TODAY(),"")` } as never;
  }
  formats(k, R, { D: MONEY, E: DATE, H: DOLLARS, J: DATE, K: '0' }, ['D', 'E', 'F', 'J']);
  list(k, 'A', R, ddList('G', 20), true);
  list(k, 'B', R, ddList('H', 231));
  dependent(k, 'C', R, 'B', 'M', 'N', ddList('N', 60));
  list(k, 'F', R, ddList('B', 5), true);
  expiryColours(k, 'E', R, 'OR($F2="Available",$F2="Reserved",$F2="")');

  // ── Elite Status ──
  const s = wb.addWorksheet(SHEETS.status);
  header(s, COLUMNS.status, [10, 22, 16, 14, 16, 16, 24, 16, 68]);
  for (const r of data.statuses) s.addRow([r.owner, r.program, r.level, r.earnedAt, r.lifetime ? null : r.expiresAt, r.lifetime ? 'Yes' : 'No', r.progress, dollars(r.valueCents), r.benefits.join('; ')]);
  formats(s, R, { D: DATE, E: DATE, H: MONEY }, ['D', 'E', 'F', 'G']);
  list(s, 'A', R, ddList('G', 20), true);
  list(s, 'B', R, ddList('H', 231));
  dependent(s, 'C', R, 'B', 'D', 'E', ddList('I', 75));
  list(s, 'F', R, ddList('D', 3), true);
  expiryColours(s, 'E', R, '$F2<>"Yes"');

  // ── Cashback ──
  const b = wb.addWorksheet(SHEETS.cashback);
  header(b, COLUMNS.cashback, [10, 32, 14, 14, 18, 16]);
  for (const r of data.cashback) b.addRow([r.owner, r.merchant, dollars(r.balanceCents), dollars(r.pendingCents), dollars(r.lifetimeCents), r.expiresAt]);
  formats(b, R, { C: MONEY, D: MONEY, E: MONEY, F: DATE }, ['C', 'D', 'E', 'F']);
  list(b, 'A', R, ddList('G', 20), true);
  list(b, 'B', R, ddList('M', 101));
  expiryColours(b, 'F', R);

  // ── Trips ── (flights, stays and cars; only the last 4 of a confirmation)
  const t = wb.addWorksheet(SHEETS.trips);
  header(t, COLUMNS.trips, [10, 10, 22, 34, 13, 13, 18, 18, 14, 12, 12, 40]);
  for (const r of data.trips ?? []) t.addRow([r.owner, r.kind, r.provider, r.title, r.startAt, r.endAt, r.origin, r.destination, r.confirmationLast4, r.pointsUsed, dollars(r.cashCents), r.notes]);
  formats(t, R, { E: DATE, F: DATE, J: '#,##0', K: MONEY }, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L']);
  list(t, 'A', R, ddList('G', 20), true);
  list(t, 'B', R, '"Flight,Hotel,Car,Train,Cruise,Other"', true);

  summary(sum, owners, P, R);
  dashboard(wb, P, R);

  // ── Dropdown options ──
  const o = wb.addWorksheet(SHEETS.dropdowns);
  cols.forEach(([h, values], i) => {
    const col = o.getColumn(i + 1);
    col.width = [22, 18, 18, 8, 4, 16, 16, 34, 16, 16, 16, 34, 34, 34][i];
    // E is an unused spacer column, hidden as in v5
    if (i === 4) col.hidden = true;
    o.getCell(1, i + 1).value = h || null;
    values.forEach((v, j) => (o.getCell(j + 2, i + 1).value = v));
  });
  o.getRow(1).font = { bold: true };
  if (!owners.length) {
    o.getCell('F1').note = 'Type the names of the people in your household here (one per row); they appear in the Account Owner drop-down. Pair each name with its Household Member on Dependent lists (columns J and K).';
    o.getCell('G1').note = "The Owner drop-down on Certificates, Credits, Elite Status and Cashback. Add each child's name when there is more than one child.";
  }

  // ── Dependent lists ──
  const d = wb.addWorksheet(SHEETS.dependent);
  const pairs: Array<[number, string, string, ReadonlyArray<readonly [string, string]>]> = [
    [1, 'Program Type', 'Program Name', L.programsByType],
    [4, 'Program', 'Status Tier', L.tiersByProgram],
    [7, 'Program', 'Certificate Type', L.certificatesByProgram],
    [10, 'Account Owner', 'Household Member', owners.map((x) => [x.name, x.role] as const)],
    [13, 'Program', 'Credit Type', L.creditsByProgram],
  ];
  for (const [col, h1, h2, rows] of pairs) {
    d.getCell(1, col).value = h1;
    d.getCell(1, col + 1).value = h2;
    rows.forEach(([a, v], j) => {
      d.getCell(j + 2, col).value = a;
      d.getCell(j + 2, col + 1).value = v;
    });
    d.getColumn(col).width = 32;
    d.getColumn(col + 1).width = 32;
  }
  d.getRow(1).font = { bold: true };
}

interface SummaryColumn {
  header: string;
  /** the Household Member value on Loyalty_Programs */
  role: string;
  /** the Owner values on the other tabs (literal) */
  owners: string[];
  /** also the names typed in the "By child" rows */
  children: boolean;
}

const PLURAL: Record<string, string> = { Child: 'Children', Partner: 'Partners', Parent: 'Parents', 'Business Partner': 'Business Partners', Other: 'Others' };

/**
 * Summary's columns: one per person with a role of their own ("Alex (Me)", "Sam (Spouse)"), one per shared role
 * ("Children"), then Household. The template has Me, Spouse and Children; Children is always there, with its "By
 * child" rows, so a child can be added to a file that has none.
 */
function summaryColumns(owners: OwnerOut[]): SummaryColumn[] {
  if (!owners.length)
    return [
      { header: 'Me', role: 'Me', owners: ['Me'], children: false },
      { header: 'Spouse', role: 'Spouse', owners: ['Spouse'], children: false },
      { header: 'Children', role: 'Child', owners: ['Child'], children: true },
    ];
  const order = ['Me', ...RELATIONSHIP_LABELS.map(([, l]) => l).filter((l) => l !== 'Me')];
  const out: SummaryColumn[] = [];
  for (const role of order) {
    const of = owners.filter((o) => o.role === role);
    if (role === 'Child') {
      out.push({ header: 'Children', role, owners: ['Child'], children: true });
      continue;
    }
    if (!of.length) continue;
    if (of.length === 1) out.push({ header: of[0].name === role ? role : `${of[0].name} (${role})`, role, owners: [...new Set([role, of[0].label])], children: false });
    else out.push({ header: PLURAL[role] ?? role, role, owners: [...new Set([role, ...of.map((o) => o.label)])], children: false });
  }
  return out;
}

/** Totals for each column and the household, from the Household Member (Loyalty_Programs) and Owner (other tabs) of each row. */
function summary(ws: Worksheet, owners: OwnerOut[], P: number, R: number) {
  const cols = summaryColumns(owners);
  const kids = owners.filter((o) => o.role === 'Child').map((o) => o.name);
  const n = cols.length;
  const colOf = (i: number) => String.fromCharCode(66 + i); // B, C, …
  ws.getColumn(1).width = 32;
  for (let i = 0; i <= Math.max(n, 3); i++) ws.getColumn(i + 2).width = 18;
  ws.getCell('A1').value = 'Household Loyalty Summary';
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = 'Yellow cells on other tabs are yours to fill; totals here update from them.';
  const band = (row: ReturnType<Worksheet['getRow']>, from: number, to: number) => {
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    for (let i = from; i <= to; i++) row.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${SUMMARY_FILL}` } };
  };
  const head = (r: number, first: string | null) => {
    const row = ws.getRow(r);
    row.values = [first, ...cols.map((c) => c.header), 'Household'];
    band(row, first ? 1 : 2, n + 2);
  };
  const lp = (col: string) => range(SHEETS.programs, col, P);
  const tab = (sheet: string, col: string) => range(sheet, col, R);
  const str = (v: string) => `"${v.replace(/"/g, '""')}"`;

  // the "By child" rows: one per child, at least CHILD_ROWS (blank ones are for names to type in)
  const childRows = Math.max(CHILD_ROWS, kids.length);
  const programTypesAt = 14;
  const byChildAt = programTypesAt + SUMMARY_TYPES.length + 1; // its header row
  const childRefs = Array.from({ length: childRows }, (_, i) => `$A$${byChildAt + 1 + i}`);

  /** a column's total on one of the other tabs: its Owner values, and for Children each "By child" name */
  const sumOwners = (c: SummaryColumn, sum: (who: string) => string) =>
    [...c.owners.map((o) => sum(str(o))), ...(c.children ? childRefs.map((ref) => `IF(${ref}="",0,${sum(ref)})`) : [])].join('+');
  const line = (r: number, label: string, per: (c: SummaryColumn) => string, fmt: string) => {
    const row = ws.getRow(r);
    row.getCell(1).value = label;
    cols.forEach((c, i) => (row.getCell(i + 2).value = { formula: per(c) } as never));
    row.getCell(n + 2).value = { formula: cols.map((_, i) => `${colOf(i)}${r}`).join('+') } as never;
    for (let i = 2; i <= n + 2; i++) row.getCell(i).numFmt = fmt;
  };
  head(4, null);
  line(5, 'Programs tracked', (c) => `COUNTIFS(${lp('D')},${str(c.role)},${lp('M')},"Yes")`, '#,##0');
  line(6, 'Balances still to enter', (c) => `COUNTIFS(${lp('D')},${str(c.role)},${lp('M')},"Yes",${lp('G')},"")`, '#,##0');
  line(7, 'Points/miles value', (c) => `SUMIFS(${lp('I')},${lp('D')},${str(c.role)},${lp('M')},"Yes")`, DOLLARS);
  line(8, 'Cashback balance', (c) => sumOwners(c, (w) => `SUMIFS(${tab(SHEETS.cashback, 'C')},${tab(SHEETS.cashback, 'A')},${w})`), DOLLARS);
  line(9, 'Certificate value (available)', (c) => sumOwners(c, (w) => `SUMIFS(${tab(SHEETS.certificates, 'G')},${tab(SHEETS.certificates, 'A')},${w},${tab(SHEETS.certificates, 'I')},"Available")`), DOLLARS);
  line(10, 'Travel credits (available)', (c) => sumOwners(c, (w) => `SUMIFS(${tab(SHEETS.credits, 'D')},${tab(SHEETS.credits, 'A')},${w},${tab(SHEETS.credits, 'F')},"Available")`), DOLLARS);
  const totalRow = ws.getRow(11);
  totalRow.getCell(1).value = 'Total value';
  for (let i = 0; i <= n; i++) totalRow.getCell(i + 2).value = { formula: `SUM(${colOf(i)}7:${colOf(i)}10)` } as never;
  for (let i = 2; i <= n + 2; i++) totalRow.getCell(i).numFmt = DOLLARS;
  totalRow.font = { bold: true };
  head(13, 'Value by program type');
  SUMMARY_TYPES.forEach((t, i) => line(programTypesAt + i, t, (c) => `SUMIFS(${lp('I')},${lp('D')},${str(c.role)},${lp('A')},${str(t)},${lp('M')},"Yes")`, DOLLARS));

  // ── By child: each child's own accounts (Account Owner on Loyalty_Programs, Owner elsewhere) ──
  const bh = ws.getRow(byChildAt);
  bh.values = ['By child', 'Programs tracked', 'Points/miles value', 'Cashback, certificates & credits', 'Total value'];
  band(bh, 1, 5);
  bh.alignment = { wrapText: true, vertical: 'middle' };
  for (let i = 0; i < childRows; i++) {
    const r = byChildAt + 1 + i;
    const a = `$A${r}`;
    const blank = (f: string) => ({ formula: `IF(${a}="","",${f})` }) as never;
    const row = ws.getRow(r);
    row.getCell(1).value = kids[i] ?? null;
    row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${INPUT_FILL}` } };
    row.getCell(2).value = blank(`COUNTIFS(${lp('C')},${a},${lp('M')},"Yes")`);
    row.getCell(3).value = blank(`SUMIFS(${lp('I')},${lp('C')},${a},${lp('M')},"Yes")`);
    row.getCell(4).value = blank(
      `SUMIFS(${tab(SHEETS.cashback, 'C')},${tab(SHEETS.cashback, 'A')},${a})+SUMIFS(${tab(SHEETS.credits, 'D')},${tab(SHEETS.credits, 'A')},${a},${tab(SHEETS.credits, 'F')},"Available")+SUMIFS(${tab(SHEETS.certificates, 'G')},${tab(SHEETS.certificates, 'A')},${a},${tab(SHEETS.certificates, 'I')},"Available")`,
    );
    row.getCell(5).value = blank(`C${r}+D${r}`);
    row.getCell(2).numFmt = '#,##0';
    for (const c of [3, 4, 5]) row.getCell(c).numFmt = DOLLARS;
  }
  const note = byChildAt + childRows + 2;
  ws.getCell(`A${note}`).value = 'Point values are estimates in cents per point; edit column H on Loyalty_Programs to use your own.';
  ws.getCell(`A${note + 1}`).value = 'Typical values: Upgraded Points, https://upgradedpoints.com/travel/points-and-miles-valuations/';
  ws.getCell(`A${note + 2}`).value =
    'Children = Household Member "Child" on Loyalty_Programs, with each child\'s name as Account Owner (type the names under "By child"). On Certificates, Credits, Elite Status and Cashback, pick the child\'s name as Owner, or "Child" when there is only one.';
}

/** Formulas only, so it is right whenever the file is opened. */
function dashboard(wb: Workbook, P: number, R: number) {
  const d = wb.addWorksheet(SHEETS.dashboard);
  d.getColumn(1).width = 28;
  for (const x of [2, 3, 4, 5, 6]) d.getColumn(x).width = 16;
  d.getCell('A1').value = 'Expiration Dashboard';
  d.getCell('A1').font = { bold: true, size: 16 };
  d.getCell('A2').value = { formula: 'TEXT(TODAY(),"yyyy-mm-dd")' } as never;
  d.getCell('B2').value = "Recalculates from today's date each time the file opens.";
  const cs = q(SHEETS.certificates);
  d.addRow([]);
  d.addRow(['Certificates expiring', 'Count', 'Estimated value']).font = { bold: true };
  const windows: Array<[string, number, number]> = [['Within 30 days', 0, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['91–180 days', 91, 180]];
  for (const [label, from, to] of windows) {
    const crit = `${cs}!$F$2:$F$${R},">="&(TODAY()+${from}),${cs}!$F$2:$F$${R},"<="&(TODAY()+${to}),${cs}!$I$2:$I$${R},"<>Used",${cs}!$I$2:$I$${R},"<>Expired"`;
    const r = d.addRow([label, { formula: `COUNTIFS(${crit})` }, { formula: `SUMIFS(${cs}!$G$2:$G$${R},${crit})` }]);
    r.getCell(3).numFmt = MONEY;
  }
  d.addRow([]);
  const header2 = d.addRow(['Points expiring', 'Owner', 'Balance', 'Expiration Date', 'Days left', 'Estimated lost value']);
  header2.font = { bold: true };
  const start = header2.number + 1;
  const ps = q(SHEETS.programs);
  // every Loyalty_Programs row
  for (let i = 0; i < P; i++) {
    const src = i + 2;
    const has = `ISNUMBER(${ps}!K${src})`;
    d.addRow([
      { formula: `IF(${has},${ps}!B${src},"")` },
      { formula: `IF(${has},${ps}!C${src},"")` },
      { formula: `IF(${has},${ps}!G${src},"")` },
      { formula: `IF(${has},${ps}!K${src},"")` },
      { formula: `IF(${has},${ps}!K${src}-TODAY(),"")` },
      { formula: `IF(${has},${ps}!I${src},"")` },
    ] as never);
  }
  d.getColumn('C').numFmt = '#,##0';
  d.getColumn('D').numFmt = DATE;
  d.getColumn('F').numFmt = MONEY;
  const end = start + P - 1;
  const band = (hex: string, cond: string, priority: number) => ({ type: 'expression', priority, stopIfTrue: true, formulae: [`AND(ISNUMBER($E${start}),${cond})`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: `FF${hex}` } } } });
  d.addConditionalFormatting({
    ref: `A${start}:F${end}`,
    rules: [band(BAND_COLOR.EXPIRED, `$E${start}<0`, 1), band(BAND_COLOR.RED, `$E${start}<30`, 2), band(BAND_COLOR.ORANGE, `$E${start}<=90`, 3), band(BAND_COLOR.YELLOW, `$E${start}<=180`, 4), band(BAND_COLOR.GREEN, 'TRUE', 5)],
  } as never);
  const legend = d.getCell('H4');
  legend.value = 'Colours';
  legend.font = { bold: true };
  ([['Under 30 days', BAND_COLOR.RED], ['30–90 days', BAND_COLOR.ORANGE], ['90–180 days', BAND_COLOR.YELLOW], ['Healthy', BAND_COLOR.GREEN], ['Expired', BAND_COLOR.EXPIRED]] as const).forEach(([t, hex], i) => {
    const cell = d.getCell(`H${5 + i}`);
    cell.value = t;
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${hex}` } };
  });
  d.getColumn('H').width = 16;
}

async function build(data: TrackerData): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ExcelJS = require('exceljs') as typeof import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PointWise';
  wb.lastModifiedBy = 'PointWise';
  wb.calcProperties = { fullCalcOnLoad: true } as never;
  fill(wb, data);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** The empty tracker: all nine tabs, headers, drop-downs, formulas and colours; no data and no household names. */
export const buildTemplateWorkbook = () => build({ programs: [], certificates: [], credits: [], statuses: [], cashback: [] });
/** The member's tracker with their data, in the same layout. */
export const buildTrackerWorkbook = (data: TrackerData) => build(data);

const csvCell = (v: unknown) => {
  if (v == null) return '';
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  // a leading = + - @ would run as a formula in a spreadsheet; prefix it so it stays text
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const fixed = (cents: number | null | undefined) => (cents == null ? '' : (Math.round(cents) / 100).toFixed(2));

export type CsvSheet = 'programs' | 'certificates' | 'credits' | 'status' | 'cashback' | 'trips';
/** One data tab as CSV (the same columns as the workbook; calculated columns carry their value). */
export function trackerCsv(data: TrackerData, sheet: CsvSheet): string {
  const rows: unknown[][] =
    sheet === 'programs'
      ? data.programs.map((r) => [r.type, r.program, r.owner, r.member, r.accountLast4 ? `…${r.accountLast4}` : '', r.tier, r.balance, r.centsPerPoint, r.balance != null && r.centsPerPoint != null ? fixed(r.balance * r.centsPerPoint) : '', r.lastUpdated, r.expiresAt, r.statusExpiresAt, r.active ? 'Yes' : 'No', r.lastActivityAt ?? null, r.expiryMonths ?? '', r.expiryRule ?? '', r.notes ?? '', '', '', r.archived ? 'Yes' : 'No', r.doNotExpire ? 'Yes' : 'No', r.updating ?? '', r.goalPoints ?? ''])
      : sheet === 'certificates'
        ? data.certificates.map((r) => [r.owner, r.program, r.type, r.quantity, r.issuedAt, r.expiresAt, fixed(r.valueCents), r.restrictions, r.status, r.notes])
        : sheet === 'credits'
          ? (data.credits ?? []).map((r) => [r.owner, r.program, r.type, fixed(r.balanceCents), r.expiresAt, r.status, r.source, fixed(r.annualCents), r.resets, r.lastUpdated, '', r.notes])
          : sheet === 'status'
            ? data.statuses.map((r) => [r.owner, r.program, r.level, r.earnedAt, r.lifetime ? '' : r.expiresAt, r.lifetime ? 'Yes' : 'No', r.progress, fixed(r.valueCents), r.benefits.join('; ')])
            : sheet === 'trips'
              ? (data.trips ?? []).map((r) => [r.owner, r.kind, r.provider, r.title, r.startAt, r.endAt, r.origin, r.destination, r.confirmationLast4, r.pointsUsed, fixed(r.cashCents), r.notes])
              : data.cashback.map((r) => [r.owner, r.merchant, fixed(r.balanceCents), fixed(r.pendingCents), fixed(r.lifetimeCents), r.expiresAt]);
  return [COLUMNS[sheet] as readonly string[], ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
