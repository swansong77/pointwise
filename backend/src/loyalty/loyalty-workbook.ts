/**
 * The "Loyalty Membership Tracker" workbook, v2 (docs/loyalty-tracker-spreadsheet.md). Nine tabs:
 *   Summary                totals per household member, from SUMIFS/COUNTIFS over the data tabs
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
 * Account numbers are written as their last 4 characters only. The template holds no household names: its owner lists
 * are blank, to be typed in; the export fills them from the member's own household.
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
  balance: number;
  centsPerPoint: number;
  lastUpdated: Date | null;
  expiresAt: Date | null;
  statusExpiresAt: Date | null;
  active: boolean;
  lastActivityAt?: Date | null;
  notes?: string | null;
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
/** A household member as the file names them: "Alex" on Loyalty_Programs, "Me" on the other tabs. */
export interface OwnerOut {
  name: string;
  /** the Household Member / Owner value used on the data tabs */
  label: string;
}
export interface TrackerData {
  programs: ProgramOut[];
  certificates: CertificateOut[];
  credits?: CreditOut[];
  statuses: StatusOut[];
  cashback: CashbackOut[];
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
  dashboard: 'Expiration Dashboard',
  dropdowns: 'Dropdown options',
  dependent: 'Dependent lists',
} as const;

export const COLUMNS = {
  programs: ['Program Type', 'Program Name', 'Account Owner', 'Household Member', 'Account Number', 'Status Tier', 'Points Balance', 'Point Value (CPP)', 'Estimated Value', 'Last Updated', 'Expiration Date', 'Status Expiration', 'Active', 'Last Activity', 'Expiry Months', 'Expiry Rule', 'Cards / Notes', 'Credit Balance ($)', 'Total Value (points + credit)'],
  certificates: ['Owner', 'Program', 'Certificate Type', 'Quantity', 'Issue Date', 'Expiration Date', 'Estimated Value', 'Restrictions', 'Status', 'Notes'],
  credits: ['Owner', 'Program', 'Credit Type', 'Balance ($)', 'Expiration Date', 'Status', 'Source / Card', 'Annual Value ($)', 'Resets', 'Last Updated', 'Days left', 'Notes'],
  status: ['Owner', 'Program', 'Status Level', 'Earned Date', 'Expiration Date', 'Lifetime Status', 'Progress to Next Level', 'Estimated Value', 'Benefits'],
  cashback: ['Owner', 'Merchant', 'Balance', 'Pending', 'Lifetime Earned', 'Expiration Date'],
} as const;

/** Rows each data tab's formulas, formats and drop-downs cover: rows 2–503 on Loyalty_Programs, 2–501 elsewhere. */
const PROGRAM_ROWS = 502;
const ROWS = 500;
const MONEY = '"$"#,##0.00';
const DOLLARS = '$#,##0';
const DATE = 'yyyy-mm-dd';
const HEADER_FILL = '1E3A8A';
const SUMMARY_FILL = '1F4E78';
/** the cells that are the member's to fill */
const INPUT_FILL = 'FFF2CC';
/** the template's Summary columns, before there is a household */
const TEMPLATE_OWNERS: OwnerOut[] = [
  { name: 'Me', label: 'Me' },
  { name: 'Spouse', label: 'Spouse' },
];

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

/** Colour a date column by how far away it is: grey expired, red < 30 days, orange 30–90, yellow 90–180, green beyond. */
function expiryColours(ws: Worksheet, column: string, last: number, extra = 'TRUE') {
  const ref = `${column}2`;
  const d = `(${ref}-TODAY())`;
  const fill = (hex: string) => ({ fill: { type: 'pattern' as const, pattern: 'solid' as const, bgColor: { argb: `FF${hex}` } } });
  ws.addConditionalFormatting({
    ref: `${column}2:${column}${last}`,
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
  const ownerValues = [...new Set([...owners.map((o) => o.label), ...labels])];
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
  const owners = data.owners?.length ? data.owners : TEMPLATE_OWNERS;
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
  header(p, COLUMNS.programs, [20, 28, 15, 18, 16, 13, 15, 18, 16, 14, 16, 17, 8, 15, 14, 52, 48, 16, 20], 2);
  const creditSum = (n: number) =>
    `IF(OR($B${n}="",$D${n}=""),"",SUMIFS(${range(SHEETS.credits, 'D', R)},${range(SHEETS.credits, 'A', R)},$D${n},${range(SHEETS.credits, 'B', R)},$B${n},${range(SHEETS.credits, 'F', R)},"Available"))`;
  const value = (n: number) => `IF(AND(ISNUMBER(G${n}),ISNUMBER(H${n})),G${n}*H${n}/100,"")`;
  const total = (n: number) => `IF(AND($I${n}="",N($R${n})=0),"",N($I${n})+N($R${n}))`;
  const expiry = (n: number) => `IF(AND(ISNUMBER(N${n}),ISNUMBER(O${n})),EDATE(N${n},O${n}),"")`;
  for (let n = 2; n <= P; n++) {
    const r = data.programs[n - 2];
    const row = p.getRow(n);
    if (r) {
      row.values = [r.type, r.program, r.owner, r.member, r.accountLast4 ? `…${r.accountLast4}` : null, r.tier, r.balance, r.centsPerPoint, null, r.lastUpdated, r.expiresAt, r.statusExpiresAt, r.active ? 'Yes' : 'No', r.lastActivityAt ?? null, null, null, r.notes ?? null];
      p.getCell(`I${n}`).value = { formula: value(n), result: dollars(r.balance * r.centsPerPoint) ?? 0 } as never;
      if (!r.expiresAt) p.getCell(`K${n}`).value = { formula: expiry(n) } as never;
    } else {
      p.getCell(`I${n}`).value = { formula: value(n) } as never;
      p.getCell(`K${n}`).value = { formula: expiry(n) } as never;
    }
    p.getCell(`R${n}`).value = { formula: creditSum(n) } as never;
    p.getCell(`S${n}`).value = { formula: total(n) } as never;
  }
  formats(p, P, { G: '#,##0', I: DOLLARS, J: DATE, K: DATE, L: DATE, N: DATE, R: DOLLARS, S: DOLLARS }, ['E', 'G', 'J', 'N']);
  list(p, 'A', P, ddList('A', 14), true);
  dependent(p, 'B', P, 'A', 'A', 'B', ddList('H', 231));
  list(p, 'C', P, ddList('F', 20));
  dependent(p, 'D', P, 'C', 'J', 'K', ddList('C', 8));
  dependent(p, 'F', P, 'B', 'D', 'E', ddList('I', 75));
  list(p, 'H', P, ddList('J', 28));
  list(p, 'M', P, ddList('D', 3), true);
  list(p, 'O', P, ddList('K', 20));
  expiryColours(p, 'K', P);
  expiryColours(p, 'L', P);

  // ── Certificates ──
  const c = wb.addWorksheet(SHEETS.certificates);
  header(c, COLUMNS.certificates, [10, 22, 32, 10, 13, 16, 16, 46, 12, 70]);
  for (const r of data.certificates) c.addRow([r.owner, r.program, r.type, r.quantity, r.issuedAt, r.expiresAt, dollars(r.valueCents), r.restrictions, r.status, r.notes]);
  formats(c, R, { E: DATE, F: DATE, G: DOLLARS }, ['D', 'E', 'F', 'G', 'I']);
  list(c, 'A', R, ddList('G', 20));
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
  list(k, 'A', R, ddList('G', 20));
  list(k, 'B', R, ddList('H', 231));
  dependent(k, 'C', R, 'B', 'M', 'N', ddList('N', 60));
  list(k, 'F', R, ddList('B', 5), true);
  expiryColours(k, 'E', R, 'OR($F2="Available",$F2="Reserved",$F2="")');

  // ── Elite Status ──
  const s = wb.addWorksheet(SHEETS.status);
  header(s, COLUMNS.status, [10, 22, 16, 14, 16, 16, 24, 16, 68]);
  for (const r of data.statuses) s.addRow([r.owner, r.program, r.level, r.earnedAt, r.lifetime ? null : r.expiresAt, r.lifetime ? 'Yes' : 'No', r.progress, dollars(r.valueCents), r.benefits.join('; ')]);
  formats(s, R, { D: DATE, E: DATE, H: MONEY }, ['D', 'E', 'F', 'G']);
  list(s, 'A', R, ddList('G', 20));
  list(s, 'B', R, ddList('H', 231));
  dependent(s, 'C', R, 'B', 'D', 'E', ddList('I', 75));
  list(s, 'F', R, ddList('D', 3), true);
  expiryColours(s, 'E', R, '$F2<>"Yes"');

  // ── Cashback ──
  const b = wb.addWorksheet(SHEETS.cashback);
  header(b, COLUMNS.cashback, [10, 32, 14, 14, 18, 16]);
  for (const r of data.cashback) b.addRow([r.owner, r.merchant, dollars(r.balanceCents), dollars(r.pendingCents), dollars(r.lifetimeCents), r.expiresAt]);
  formats(b, R, { C: MONEY, D: MONEY, E: MONEY, F: DATE }, ['C', 'D', 'E', 'F']);
  list(b, 'A', R, ddList('G', 20));
  list(b, 'B', R, ddList('M', 101));
  expiryColours(b, 'F', R);

  summary(sum, owners, P, R);
  dashboard(wb, R);

  // ── Dropdown options ──
  const o = wb.addWorksheet(SHEETS.dropdowns);
  cols.forEach(([h, values], i) => {
    const col = o.getColumn(i + 1);
    col.width = [22, 18, 18, 8, 4, 16, 16, 34, 16, 16, 16, 34, 34, 34][i];
    o.getCell(1, i + 1).value = h || null;
    values.forEach((v, j) => (o.getCell(j + 2, i + 1).value = v));
  });
  o.getRow(1).font = { bold: true };
  if (!data.owners?.length) o.getCell('F1').note = 'Type the names of the people in your household here (one per row); they appear in the Account Owner drop-down.';

  // ── Dependent lists ──
  const d = wb.addWorksheet(SHEETS.dependent);
  const pairs: Array<[number, string, string, ReadonlyArray<readonly [string, string]>]> = [
    [1, 'Program Type', 'Program Name', L.programsByType],
    [4, 'Program', 'Status Tier', L.tiersByProgram],
    [7, 'Program', 'Certificate Type', L.certificatesByProgram],
    [10, 'Account Owner', 'Household Member', (data.owners ?? []).map((x) => [x.name, x.label] as const)],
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

/** Totals per household member and for the household, by the Household Member / Owner value of each row. */
function summary(ws: Worksheet, owners: OwnerOut[], P: number, R: number) {
  const n = owners.length;
  const colOf = (i: number) => String.fromCharCode(66 + i); // B, C, …
  ws.getColumn(1).width = 32;
  for (let i = 0; i <= n; i++) ws.getColumn(i + 2).width = 18;
  ws.getCell('A1').value = 'Household Loyalty Summary';
  ws.getCell('A1').font = { bold: true, size: 14 };
  ws.getCell('A2').value = 'Yellow cells on the other tabs are yours to fill; totals here update from them.';
  const head = (r: number, first: string | null) => {
    const row = ws.getRow(r);
    row.values = [first, ...owners.map((o) => (o.name === o.label ? o.label : `${o.name} (${o.label})`)), 'Household'];
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    for (let i = first ? 1 : 2; i <= n + 2; i++) row.getCell(i).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${SUMMARY_FILL}` } };
  };
  const lp = (col: string) => range(SHEETS.programs, col, P);
  const tab = (sheet: string, col: string) => range(sheet, col, R);
  const line = (r: number, label: string, per: (who: string) => string, fmt: string, bold = false) => {
    const row = ws.getRow(r);
    row.getCell(1).value = label;
    owners.forEach((o, i) => (row.getCell(i + 2).value = { formula: per(`"${o.label.replace(/"/g, '""')}"`) } as never));
    row.getCell(n + 2).value = { formula: owners.length ? owners.map((_, i) => `${colOf(i)}${r}`).join('+') : '0' } as never;
    for (let i = 2; i <= n + 2; i++) row.getCell(i).numFmt = fmt;
    if (bold) row.font = { bold: true };
  };
  head(4, null);
  line(5, 'Programs tracked', (w) => `COUNTIFS(${lp('D')},${w},${lp('M')},"Yes")`, '#,##0');
  line(6, 'Balances still to enter', (w) => `COUNTIFS(${lp('D')},${w},${lp('M')},"Yes",${lp('G')},"")`, '#,##0');
  line(7, 'Points/miles value', (w) => `SUMIFS(${lp('I')},${lp('D')},${w},${lp('M')},"Yes")`, DOLLARS);
  line(8, 'Cashback balance', (w) => `SUMIFS(${tab(SHEETS.cashback, 'C')},${tab(SHEETS.cashback, 'A')},${w})`, DOLLARS);
  line(9, 'Certificate value (available)', (w) => `SUMIFS(${tab(SHEETS.certificates, 'G')},${tab(SHEETS.certificates, 'A')},${w},${tab(SHEETS.certificates, 'I')},"Available")`, DOLLARS);
  line(10, 'Travel credits (available)', (w) => `SUMIFS(${tab(SHEETS.credits, 'D')},${tab(SHEETS.credits, 'A')},${w},${tab(SHEETS.credits, 'F')},"Available")`, DOLLARS);
  const totalRow = ws.getRow(11);
  totalRow.getCell(1).value = 'Total value';
  for (let i = 0; i <= n; i++) totalRow.getCell(i + 2).value = { formula: `SUM(${colOf(i)}7:${colOf(i)}10)` } as never;
  for (let i = 2; i <= n + 2; i++) totalRow.getCell(i).numFmt = DOLLARS;
  totalRow.font = { bold: true };
  head(13, 'Value by program type');
  PROGRAM_TYPES.forEach((t, i) => line(14 + i, t.label, (w) => `SUMIFS(${lp('I')},${lp('D')},${w},${lp('A')},"${t.label}",${lp('M')},"Yes")`, DOLLARS));
  const note = 14 + PROGRAM_TYPES.length + 1;
  ws.getCell(`A${note}`).value = 'Point values are estimates in cents per point; edit column H on Loyalty_Programs to use your own.';
  ws.getCell(`A${note + 1}`).value = 'Household Member (Loyalty_Programs) and Owner (the other tabs) decide which column a row counts in.';
}

/** Formulas only, so it is right whenever the file is opened. */
function dashboard(wb: Workbook, R: number) {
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
  for (let i = 0; i < ROWS; i++) {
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
  const end = start + ROWS - 1;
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

export type CsvSheet = 'programs' | 'certificates' | 'credits' | 'status' | 'cashback';
/** One data tab as CSV (the same columns as the workbook; calculated columns carry their value). */
export function trackerCsv(data: TrackerData, sheet: CsvSheet): string {
  const rows: unknown[][] =
    sheet === 'programs'
      ? data.programs.map((r) => [r.type, r.program, r.owner, r.member, r.accountLast4 ? `…${r.accountLast4}` : '', r.tier, r.balance, r.centsPerPoint, fixed(r.balance * r.centsPerPoint), r.lastUpdated, r.expiresAt, r.statusExpiresAt, r.active ? 'Yes' : 'No', r.lastActivityAt ?? null, '', '', r.notes ?? '', '', ''])
      : sheet === 'certificates'
        ? data.certificates.map((r) => [r.owner, r.program, r.type, r.quantity, r.issuedAt, r.expiresAt, fixed(r.valueCents), r.restrictions, r.status, r.notes])
        : sheet === 'credits'
          ? (data.credits ?? []).map((r) => [r.owner, r.program, r.type, fixed(r.balanceCents), r.expiresAt, r.status, r.source, fixed(r.annualCents), r.resets, r.lastUpdated, '', r.notes])
          : sheet === 'status'
            ? data.statuses.map((r) => [r.owner, r.program, r.level, r.earnedAt, r.lifetime ? '' : r.expiresAt, r.lifetime ? 'Yes' : 'No', r.progress, fixed(r.valueCents), r.benefits.join('; ')])
            : data.cashback.map((r) => [r.owner, r.merchant, fixed(r.balanceCents), fixed(r.pendingCents), fixed(r.lifetimeCents), r.expiresAt]);
  return [COLUMNS[sheet] as readonly string[], ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
