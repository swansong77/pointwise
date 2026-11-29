/**
 * The "Loyalty Membership Tracker" workbook (docs/loyalty-tracker-spreadsheet.md): the same sheets the import reads —
 * Loyalty_Programs, Certificates, Elite Status, Cashback — plus an Expiration Dashboard that recalculates from TODAY()
 * every time the file is opened, colour bands as conditional formatting, and drop-down lists.
 *
 * The empty template and the export are built by the same code, so an exported file can be edited and imported back.
 * Account numbers are written as their last 4 characters only.
 */
import type { Workbook, Worksheet } from 'exceljs';
import { BAND_COLOR } from '../domain/loyalty-expiry-dashboard';
import { PROGRAM_TYPES, RELATIONSHIP_LABELS } from '../domain/loyalty-import';

export interface ProgramOut {
  type: string;
  program: string;
  owner: string;
  member: string;
  accountLast4: string | null;
  tier: string | null;
  balance: number;
  centsPerPoint: number;
  lastUpdated: Date | null;
  expiresAt: Date | null;
  statusExpiresAt: Date | null;
  active: boolean;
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
export interface TrackerData {
  programs: ProgramOut[];
  certificates: CertificateOut[];
  statuses: StatusOut[];
  cashback: CashbackOut[];
}

export const SHEETS = { programs: 'Loyalty_Programs', certificates: 'Certificates', status: 'Elite Status', cashback: 'Cashback', dashboard: 'Expiration Dashboard', dropdowns: 'Dropdown options' } as const;

export const COLUMNS = {
  programs: ['Program Type', 'Program Name', 'Account Owner', 'Household Member', 'Account Number', 'Status Tier', 'Points Balance', 'Point Value (CPP)', 'Estimated Value', 'Last Updated', 'Expiration Date', 'Status Expiration', 'Active'],
  certificates: ['Owner', 'Program', 'Certificate Type', 'Quantity', 'Issue Date', 'Expiration Date', 'Estimated Value', 'Restrictions', 'Status', 'Notes'],
  status: ['Owner', 'Program', 'Status Level', 'Earned Date', 'Expiration Date', 'Lifetime Status', 'Progress to Next Level', 'Estimated Value', 'Benefits'],
  cashback: ['Owner', 'Merchant', 'Balance', 'Pending', 'Lifetime Earned', 'Expiration Date'],
} as const;

/** Rows each sheet's formulas, formats and drop-downs cover (data beyond this still imports). */
const ROWS = 500;
const MONEY = '"$"#,##0.00';
const DATE = 'yyyy-mm-dd';
const HEADER_FILL = '1E3A8A';

const KIND_LABEL: Record<string, string> = {
  AIRLINE: 'Airline', HOTEL: 'Hotel', SHOPPING: 'Shopping Portal', MERCHANT: 'Merchant Rewards', RETAIL: 'Merchant Rewards', DINING: 'Dining Program', CRUISE: 'Cruise Line',
  RENTAL_CAR: 'Rental Car', GAS: 'Gas Rewards', ENTERTAINMENT: 'Entertainment Rewards', CASINO: 'Other', OTHER: 'Other',
};
export const programTypeLabel = (kind: string, isBank: boolean) => (isBank ? 'Credit Card Rewards' : KIND_LABEL[kind] ?? 'Other');

function header(ws: Worksheet, names: readonly string[], widths: number[]) {
  ws.addRow([...names]);
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${HEADER_FILL}` } };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.height = 30;
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: names.length } };
  names.forEach((_, i) => (ws.getColumn(i + 1).width = widths[i] ?? 14));
}

/** Colour a date column by how far away it is: grey expired, red < 30 days, orange 30–90, yellow 90–180, green beyond. */
function expiryColours(ws: Worksheet, column: string, extra = 'TRUE') {
  const ref = `${column}2`;
  const d = `(${ref}-TODAY())`;
  const fill = (hex: string) => ({ fill: { type: 'pattern' as const, pattern: 'solid' as const, bgColor: { argb: `FF${hex}` } } });
  ws.addConditionalFormatting({
    ref: `${column}2:${column}${ROWS + 1}`,
    rules: [
      { type: 'expression', priority: 1, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<0)`], style: fill(BAND_COLOR.EXPIRED) },
      { type: 'expression', priority: 2, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<30)`], style: fill(BAND_COLOR.RED) },
      { type: 'expression', priority: 3, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<=90)`], style: fill(BAND_COLOR.ORANGE) },
      { type: 'expression', priority: 4, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra},${d}<=180)`], style: fill(BAND_COLOR.YELLOW) },
      { type: 'expression', priority: 5, stopIfTrue: true, formulae: [`AND(ISNUMBER(${ref}),${extra})`], style: fill(BAND_COLOR.GREEN) },
    ],
  } as never);
}

function list(ws: Worksheet, column: string, source: string) {
  for (let r = 2; r <= ROWS + 1; r++) ws.getCell(`${column}${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: [source] };
}

function formats(ws: Worksheet, money: string[], dates: string[]) {
  for (const c of money) ws.getColumn(c).numFmt = MONEY;
  for (const c of dates) ws.getColumn(c).numFmt = DATE;
}

const dollars = (cents: number) => Math.round(cents) / 100;

function fill(wb: Workbook, data: TrackerData) {
  const dd = `'${SHEETS.dropdowns}'`;

  // ── Loyalty_Programs ──
  const p = wb.addWorksheet(SHEETS.programs);
  header(p, COLUMNS.programs, [20, 30, 16, 16, 14, 16, 15, 12, 14, 13, 14, 14, 8]);
  data.programs.forEach((r, i) => {
    const n = i + 2;
    p.addRow([r.type, r.program, r.owner, r.member, r.accountLast4 ? `…${r.accountLast4}` : null, r.tier, r.balance, r.centsPerPoint, null, r.lastUpdated, r.expiresAt, r.statusExpiresAt, r.active ? 'Yes' : 'No']);
    p.getCell(`I${n}`).value = { formula: `IF(AND(ISNUMBER(G${n}),ISNUMBER(H${n})),G${n}*H${n}/100,"")`, result: dollars(r.balance * r.centsPerPoint) } as never;
  });
  for (let n = data.programs.length + 2; n <= ROWS + 1; n++) p.getCell(`I${n}`).value = { formula: `IF(AND(ISNUMBER(G${n}),ISNUMBER(H${n})),G${n}*H${n}/100,"")` } as never;
  formats(p, ['I'], ['J', 'K', 'L']);
  p.getColumn('G').numFmt = '#,##0';
  list(p, 'A', `${dd}!$A$2:$A$${PROGRAM_TYPES.length + 1}`);
  list(p, 'D', `${dd}!$C$2:$C$${RELATIONSHIP_LABELS.length + 1}`);
  list(p, 'M', `${dd}!$D$2:$D$3`);
  expiryColours(p, 'K');
  expiryColours(p, 'L');

  // ── Certificates ──
  const c = wb.addWorksheet(SHEETS.certificates);
  header(c, COLUMNS.certificates, [16, 18, 34, 9, 12, 14, 14, 30, 12, 30]);
  for (const r of data.certificates) c.addRow([r.owner, r.program, r.type, r.quantity, r.issuedAt, r.expiresAt, dollars(r.valueCents), r.restrictions, r.status, r.notes]);
  formats(c, ['G'], ['E', 'F']);
  list(c, 'I', `${dd}!$B$2:$B$5`);
  // only unused certificates get a colour
  expiryColours(c, 'F', 'OR($I2="Available",$I2="Reserved",$I2="")');

  // ── Elite Status ──
  const s = wb.addWorksheet(SHEETS.status);
  header(s, COLUMNS.status, [16, 22, 20, 12, 14, 10, 18, 14, 40]);
  for (const r of data.statuses) s.addRow([r.owner, r.program, r.level, r.earnedAt, r.lifetime ? null : r.expiresAt, r.lifetime ? 'Yes' : 'No', r.progress, dollars(r.valueCents), r.benefits.join('; ')]);
  formats(s, ['H'], ['D', 'E']);
  list(s, 'F', `${dd}!$D$2:$D$3`);
  expiryColours(s, 'E', '$F2<>"Yes"');

  // ── Cashback ──
  const k = wb.addWorksheet(SHEETS.cashback);
  header(k, COLUMNS.cashback, [16, 24, 12, 12, 14, 14]);
  for (const r of data.cashback) k.addRow([r.owner, r.merchant, dollars(r.balanceCents), dollars(r.pendingCents), dollars(r.lifetimeCents), r.expiresAt]);
  formats(k, ['C', 'D', 'E'], ['F']);
  expiryColours(k, 'F');

  // ── Expiration Dashboard ── (formulas only, so it is right whenever the file is opened)
  const d = wb.addWorksheet(SHEETS.dashboard);
  d.getColumn(1).width = 28;
  for (const x of [2, 3, 4, 5, 6]) d.getColumn(x).width = 16;
  d.getCell('A1').value = 'Expiration Dashboard';
  d.getCell('A1').font = { bold: true, size: 16 };
  d.getCell('A2').value = { formula: 'TEXT(TODAY(),"yyyy-mm-dd")' } as never;
  d.getCell('B2').value = 'Recalculates from today\'s date each time the file opens.';
  const cs = `'${SHEETS.certificates}'`;
  d.addRow([]);
  d.addRow(['Certificates expiring', 'Count', 'Estimated value']).font = { bold: true };
  const windows: Array<[string, number, number]> = [['Within 30 days', 0, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['91–180 days', 91, 180]];
  for (const [label, from, to] of windows) {
    const crit = `${cs}!$F$2:$F$${ROWS + 1},">="&(TODAY()+${from}),${cs}!$F$2:$F$${ROWS + 1},"<="&(TODAY()+${to}),${cs}!$I$2:$I$${ROWS + 1},"<>Used",${cs}!$I$2:$I$${ROWS + 1},"<>Expired"`;
    const r = d.addRow([label, { formula: `COUNTIFS(${crit})` }, { formula: `SUMIFS(${cs}!$G$2:$G$${ROWS + 1},${crit})` }]);
    r.getCell(3).numFmt = MONEY;
  }
  d.addRow([]);
  const header2 = d.addRow(['Points expiring', 'Owner', 'Balance', 'Expiration Date', 'Days left', 'Estimated lost value']);
  header2.font = { bold: true };
  const start = header2.number + 1;
  const ps = `'${SHEETS.programs}'`;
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

  // ── Dropdown options ──
  const o = wb.addWorksheet(SHEETS.dropdowns);
  o.addRow(['Program Type', 'Certificate Status', 'Household Member', 'Yes/No']).font = { bold: true };
  const statuses = ['Available', 'Reserved', 'Used', 'Expired'];
  const rels = RELATIONSHIP_LABELS.map(([, l]) => l);
  for (let i = 0; i < Math.max(PROGRAM_TYPES.length, rels.length); i++) o.addRow([PROGRAM_TYPES[i]?.label ?? null, statuses[i] ?? null, rels[i] ?? null, ['Yes', 'No'][i] ?? null]);
  [22, 18, 18, 8].forEach((w, i) => (o.getColumn(i + 1).width = w));
}

async function build(data: TrackerData): Promise<Buffer> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ExcelJS = require('exceljs') as typeof import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PointWise';
  wb.calcProperties = { fullCalcOnLoad: true } as never;
  fill(wb, data);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** The empty tracker: headers, drop-downs, formulas and colours, no data. */
export const buildTemplateWorkbook = () => build({ programs: [], certificates: [], statuses: [], cashback: [] });
/** The member's tracker with their data. */
export const buildTrackerWorkbook = (data: TrackerData) => build(data);

const csvCell = (v: unknown) => {
  if (v == null) return '';
  const s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  // a leading = + - @ would run as a formula in a spreadsheet; prefix it so it stays text
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** One sheet as CSV (the same columns as the workbook). */
export function trackerCsv(data: TrackerData, sheet: 'programs' | 'certificates' | 'status' | 'cashback'): string {
  const rows: unknown[][] =
    sheet === 'programs'
      ? data.programs.map((r) => [r.type, r.program, r.owner, r.member, r.accountLast4 ? `…${r.accountLast4}` : '', r.tier, r.balance, r.centsPerPoint, dollars(r.balance * r.centsPerPoint).toFixed(2), r.lastUpdated, r.expiresAt, r.statusExpiresAt, r.active ? 'Yes' : 'No'])
      : sheet === 'certificates'
        ? data.certificates.map((r) => [r.owner, r.program, r.type, r.quantity, r.issuedAt, r.expiresAt, dollars(r.valueCents).toFixed(2), r.restrictions, r.status, r.notes])
        : sheet === 'status'
          ? data.statuses.map((r) => [r.owner, r.program, r.level, r.earnedAt, r.lifetime ? '' : r.expiresAt, r.lifetime ? 'Yes' : 'No', r.progress, dollars(r.valueCents).toFixed(2), r.benefits.join('; ')])
          : data.cashback.map((r) => [r.owner, r.merchant, dollars(r.balanceCents).toFixed(2), dollars(r.pendingCents).toFixed(2), dollars(r.lifetimeCents).toFixed(2), r.expiresAt]);
  return [COLUMNS[sheet] as readonly string[], ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
