import { looksLikeOfx, ofxDate, parseStatementOfx } from "../../../src/domain/spend-ofx";

/** OFX / QFX statements: SGML (1.x) and XML (2.x), signs, FITID keys, period and masked account digits. Synthetic files. */
const SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>USD
<CCACCTFROM><ACCTID>4111000000009876</CCACCTFROM>
<BANKTRANLIST><DTSTART>20261101<DTEND>20261130120000.000[-5:EST]
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261105120000<TRNAMT>-42.10<FITID>A1<NAME>FIXTURE BISTRO &amp; BAR<MEMO>table 4</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261110<TRNAMT>25.00<FITID>A2<NAME>FIXTURE BISTRO CREDIT</STMTTRN>
<STMTTRN><TRNTYPE>PAYMENT<DTPOSTED>20261112<TRNAMT>500.00<FITID>A3<NAME>PAYMENT THANK YOU</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261199<TRNAMT>-1.00<FITID>A4<NAME>BAD DATE</STMTTRN>
</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

const XML = `<?xml version="1.0" encoding="UTF-8"?><?OFX OFXHEADER="200" VERSION="220"?>
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>371400000012345</ACCTID></BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261001</DTSTART><DTEND>20261031</DTEND>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261003</DTPOSTED><TRNAMT>-9.99</TRNAMT><FITID>X1</FITID><NAME>FIXTURE STREAMING</NAME></STMTTRN>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261003</DTPOSTED><TRNAMT>-9.99</TRNAMT><NAME>FIXTURE STREAMING</NAME></STMTTRN>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261003</DTPOSTED><TRNAMT>-9.99</TRNAMT><NAME>FIXTURE STREAMING</NAME></STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

describe("OFX / QFX statements", () => {
  it("recognises OFX by name or header, not CSV or PDF", () => {
    expect(looksLikeOfx("activity.qfx", "")).toBe(true);
    expect(looksLikeOfx("download", SGML.slice(0, 200))).toBe(true);
    expect(looksLikeOfx("download", XML.slice(0, 200))).toBe(true);
    expect(looksLikeOfx("activity.csv", "Date,Description,Amount")).toBe(false);
    expect(looksLikeOfx("s.pdf", "%PDF-1.4")).toBe(false);
  });

  it("reads SGML transactions with PointWise's signs (purchases positive) and classifies them", () => {
    const p = parseStatementOfx(SGML, "card-1");
    expect(p.rows.map((r) => [r.occurredAt.toISOString().slice(0, 10), r.signedCents, r.kind, r.description])).toEqual([
      ["2026-11-05", 42_10, "PURCHASE", "FIXTURE BISTRO & BAR table 4"],
      ["2026-11-10", -25_00, "CREDIT", "FIXTURE BISTRO CREDIT"],
      ["2026-11-12", -500_00, "PAYMENT", "PAYMENT THANK YOU"],
    ]);
    expect(p.errors).toEqual([{ line: 4, message: "Transaction 4: no date" }]);
    expect(p.period.start?.toISOString().slice(0, 10)).toBe("2026-11-01");
    expect(p.period.end?.toISOString().slice(0, 10)).toBe("2026-11-30");
  });

  it("keys rows by FITID (stable across downloads), else by date, amount, description and count", () => {
    const a = parseStatementOfx(SGML, "card-1").rows.map((r) => r.externalId);
    const b = parseStatementOfx(SGML.replace("table 4", "table 5"), "card-1").rows.map((r) => r.externalId);
    expect(a[0]).toBe(b[0]);
    expect(a.every((x) => x.startsWith("ofx:"))).toBe(true);
    expect(parseStatementOfx(SGML, "card-2").rows[0].externalId).not.toBe(a[0]);
    const x = parseStatementOfx(XML, "card-1").rows.map((r) => r.externalId);
    expect(new Set(x).size).toBe(3);
  });

  it("keeps only the last digits of the account: 4, or 5 for a 15-digit Amex number", () => {
    expect(parseStatementOfx(SGML, "c").accountDigits).toBe("9876");
    expect(parseStatementOfx(XML, "c").accountDigits).toBe("12345");
    expect(JSON.stringify(parseStatementOfx(SGML, "c"))).not.toContain("4111000000009876");
    expect(parseStatementOfx(SGML.replace("4111000000009876", "XXXX"), "c").accountDigits).toBeNull();
  });

  it("rejects a file that is not OFX, and reads dates strictly", () => {
    expect(() => parseStatementOfx("Date,Amount", "c")).toThrow(/not an OFX/);
    expect(ofxDate("20260230")).toBeNull();
    expect(ofxDate("20261231235959")?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(ofxDate(null)).toBeNull();
  });
});
