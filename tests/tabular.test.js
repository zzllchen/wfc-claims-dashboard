/* node tests/tabular.test.js - the spreadsheet reader behind Flow Audit (js/tabular.js): dates, amounts, csv, a real .xlsx built here, and the heading row */
'use strict';
const assert = require('assert');
const T = require('../js/tabular.js');
const JSZip = require('../vendor/jszip.min.js');
const ok = (name, fn) => Promise.resolve().then(fn).then(() => console.log('ok  ' + name));

(async () => {
  await ok('dates: day first by default, ISO, words, Excel day numbers, two-digit years; nonsense is empty', () => {
    assert.strictEqual(T.parseDate('05/10/2026', 'dmy'), '2026-10-05');
    assert.strictEqual(T.parseDate('05/10/2026', 'mdy'), '2026-05-10');
    assert.strictEqual(T.parseDate('2026-10-05'), '2026-10-05');
    assert.strictEqual(T.parseDate('2026-10-05 14:30:00'), '2026-10-05');
    assert.strictEqual(T.parseDate('5-Oct-26', 'dmy'), '2026-10-05');
    assert.strictEqual(T.parseDate('5 October 2026'), '2026-10-05');
    assert.strictEqual(T.parseDate('Mon, 5 Oct 2026'), '2026-10-05');
    assert.strictEqual(T.parseDate('Oct 5, 2026'), '2026-10-05');
    assert.strictEqual(T.parseDate('5 Mac 2026'), '2026-03-05');             // Bahasa Melayu month
    assert.strictEqual(T.parseDate(46300), '2026-10-05');                    // an Excel day number
    assert.strictEqual(T.parseDate('46300'), '2026-10-05');
    assert.strictEqual(T.parseDate('31/02/2026', 'dmy'), '');
    assert.strictEqual(T.parseDate('Total'), '');
    assert.strictEqual(T.parseDate(''), '');
    assert.strictEqual(T.parseDate(12.5), '');
  });
  await ok('which number is the day is settled by the file: a 25 in the first place means day first, in the second month first', () => {
    assert.strictEqual(T.detectOrder(['05/10/2026', '25/10/2026']), 'dmy');
    assert.strictEqual(T.detectOrder(['05/10/2026', '10/25/2026']), 'mdy');
    assert.strictEqual(T.detectOrder(['05/10/2026']), 'dmy');
    assert.strictEqual(T.detectOrder([]), 'dmy');
  });
  await ok('months: 2026-10, Oct 2026, October, 10/2026, a date', () => {
    assert.strictEqual(T.parseMonth('2026-10'), '2026-10');
    assert.strictEqual(T.parseMonth('Oct 2026'), '2026-10');
    assert.strictEqual(T.parseMonth('October', 2026), '2026-10');
    assert.strictEqual(T.parseMonth('Oct-26'), '2026-10');
    assert.strictEqual(T.parseMonth('10/2026'), '2026-10');
    assert.strictEqual(T.parseMonth('15/10/2026'), '2026-10');
    assert.strictEqual(T.parseMonth('October'), '');
    assert.strictEqual(T.parseMonth('hello world 1'), '');
  });
  await ok('amounts: RM, commas, brackets, a trailing minus, a decimal comma', () => {
    assert.strictEqual(T.parseAmount('RM 1,234.50'), 1234.5);
    assert.strictEqual(T.parseAmount('1,234.50'), 1234.5);
    assert.strictEqual(T.parseAmount('(12.00)'), -12);
    assert.strictEqual(T.parseAmount('-12.5'), -12.5);
    assert.strictEqual(T.parseAmount('12.50-'), -12.5);
    assert.strictEqual(T.parseAmount('12,50'), 12.5);
    assert.strictEqual(T.parseAmount('1,234'), 1234);
    assert.strictEqual(T.parseAmount('1.234,50'), 1234.5);
    assert.strictEqual(T.parseAmount('MYR 60'), 60);
    assert.strictEqual(T.parseAmount(60), 60);
    assert.ok(isNaN(T.parseAmount('n/a')));
    assert.ok(isNaN(T.parseAmount('')));
  });
  await ok('csv: quotes, a comma and a new line inside a cell, a BOM, semicolons and tabs', () => {
    assert.deepStrictEqual(T.parseCsv('﻿a,b,c\r\n1,"x, y",3\r\n"he said ""hi""","two\nlines",z\r\n'), [['a', 'b', 'c'], ['1', 'x, y', '3'], ['he said "hi"', 'two\nlines', 'z']]);
    assert.deepStrictEqual(T.parseCsv('a;b\n1,5;2\n'), [['a', 'b'], ['1,5', '2']]);
    assert.deepStrictEqual(T.parseCsv('a\tb\n1\t2'), [['a', 'b'], ['1', '2']]);
    assert.deepStrictEqual(T.parseCsv('a,b\n1,2\n\n3,4'), [['a', 'b'], ['1', '2'], [''], ['3', '4']]);
  });
  await ok('the csv we hand back keeps text that Excel would run as a formula as text', () => {
    const out = T.toCsv([['a', 'b'], ['=1+1', 'x,y']]);
    assert.ok(out.startsWith('﻿'));
    assert.ok(out.includes("'=1+1") && out.includes('"x,y"'));
  });
  await ok('the heading row is found below a title; empty headings get a column name; repeats are told apart; blank rows are dropped and row numbers kept', () => {
    const rows = [['Expense report', ''], ['Generated 01/12/2026', ''], ['Name', 'Date', '', 'Amount', 'Name'], ['Ali', '01/10/2026', 'x', 12, 'y'], [], ['Siti', '02/10/2026', 'x', 5, 'y']];
    const t = T.toTable(rows);
    assert.strictEqual(t.headerRow, 3);
    assert.deepStrictEqual(t.headers, ['Name', 'Date', 'Column C', 'Amount', 'Name (2)']);
    assert.deepStrictEqual(t.rows.map((r) => r.no), [4, 6]);
  });

  // a real .xlsx, written the way Excel does: shared strings, a date-styled cell, an inline string, a sparse row, a hidden sheet, an escaped ampersand
  const content = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
  const zip = new JSZip();
  zip.file('[Content_Types].xml', content);
  zip.file('xl/workbook.xml', '<workbook xmlns:r="x"><workbookPr/><sheets><sheet name="Claims &amp; more" sheetId="1" r:id="rId1"/><sheet name="Hidden" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>');
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Name</t></si><si><t>Date</t></si><si><t>Amount</t></si><si><r><t>Ali </t></r><r><t>Tan</t></r></si><si><t>Kopitiam &amp; Co</t><rPh><t>ignore</t></rPh></si></sst>');
  zip.file('xl/styles.xml', '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="0.00"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="14"/><xf numFmtId="165"/></cellXfs></styleSheet>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData>'
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" s="1"><v>46300</v></c><c r="C2" s="3"><v>12.5</v></c></row>'
    + '<row r="4"><c r="A4" t="inlineStr"><is><t>Siti</t></is></c><c r="B4" s="2"><v>46301</v></c><c r="D4" t="s"><v>4</v></c></row>'
    + '</sheetData></worksheet>');
  zip.file('xl/worksheets/sheet2.xml', '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>secret</t></is></c></row></sheetData></worksheet>');
  const buf = await zip.generateAsync({ type: 'arraybuffer' });

  await ok('xlsx: sheets, shared and rich strings, dates by cell style, sparse cells, entities; hidden sheets are left out', async () => {
    const wb = await T.readXlsx(buf, JSZip);
    assert.strictEqual(wb.sheets.length, 1);
    assert.strictEqual(wb.sheets[0].name, 'Claims & more');
    const r = wb.sheets[0].rows;
    assert.deepStrictEqual(r[0], ['Name', 'Date', 'Amount']);
    assert.deepStrictEqual(r[1], ['Ali Tan', '2026-10-05', 12.5]);
    assert.deepStrictEqual(r[2], []);                                                 // a row the file does not have
    assert.deepStrictEqual(r[3], ['Siti', '2026-10-06', '', 'Kopitiam & Co']);
  });
  await ok('readFile: an xlsx by its first bytes, a csv by text, and plain words for files it cannot read', async () => {
    const asFile = (name, data) => ({ name, size: data.byteLength || data.length, arrayBuffer: async () => (data instanceof ArrayBuffer ? data : new TextEncoder().encode(data).buffer) });
    const x = await T.readFile(asFile('claims.xlsx', buf), JSZip);
    assert.strictEqual(x.sheets[0].rows[1][0], 'Ali Tan');
    const c = await T.readFile(asFile('claims.csv', 'a,b\n1,2\n'), JSZip);
    assert.deepStrictEqual(c.sheets[0].rows, [['a', 'b'], ['1', '2']]);
    await assert.rejects(() => T.readFile(asFile('old.xls', 'x'), JSZip), /\.xlsx/);
    await assert.rejects(() => T.readFile(asFile('scan.pdf', 'x'), JSZip), /PDF/);
    await assert.rejects(() => T.readFile({ name: 'big.csv', size: 40 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) }, JSZip), /30 MB/);
    await assert.rejects(() => T.readXlsx(new JSZip().generateAsync({ type: 'arraybuffer' }).then((b) => b), JSZip), /Excel/);
  });
  console.log('tabular tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
