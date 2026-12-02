/* node tests/match.test.js - the supplier invoice matcher (js/match.js): columns, each check on small hand-made tables, the made-up sample, the exports */
'use strict';
const assert = require('assert');
const T = require('../js/tabular.js');
const M = require('../js/match.js');
const ok = (name, fn) => { fn(); console.log('ok  ' + name); };

const table = (rows) => T.toTable(rows);
const src = (inv, pos, rec) => {
  const out = {};
  [['invoices', inv], ['pos', pos], ['receipts', rec]].forEach(([k, rows]) => { if (rows) { const data = table(rows); out[k] = { data, map: M.guess(data, M.FIELDS[k]) }; } });
  return out;
};
const run = (inv, pos, rec) => M.run(src(inv, pos, rec));
const of = (rep, check) => rep.flags.filter((f) => f.check === check);
const IH = ['Supplier', 'Invoice No', 'Invoice Date', 'PO No', 'Item', 'Qty', 'Unit Price', 'Amount'];
const PH = ['PO No', 'PO Date', 'Supplier', 'Item', 'Qty Ordered', 'Unit Price', 'Amount'];
const RH = ['GRN No', 'Received Date', 'PO No', 'Item', 'Qty Received'];
const NOW = new Date(2026, 11, 2);

ok('columns: invoices, purchase orders and goods received are each matched from their headings', () => {
  const s = src([IH, ['A Sdn Bhd', 'I1', '01/10/2026', 'PO1', 'Rice', 10, 5, 50]], [PH, ['PO1', '01/10/2026', 'A Sdn Bhd', 'Rice', 10, 5, 50]], [RH, ['G1', '03/10/2026', 'PO1', 'Rice', 10]]);
  const name = (k, f) => s[k].data.headers[s[k].map[f]];
  assert.deepStrictEqual(['supplier', 'invoice', 'amount', 'date', 'po', 'item', 'qty', 'price'].map((f) => name('invoices', f)), ['Supplier', 'Invoice No', 'Amount', 'Invoice Date', 'PO No', 'Item', 'Qty', 'Unit Price']);
  assert.deepStrictEqual(['po', 'date', 'supplier', 'item', 'qty', 'price', 'amount'].map((f) => name('pos', f)), ['PO No', 'PO Date', 'Supplier', 'Item', 'Qty Ordered', 'Unit Price', 'Amount']);
  assert.deepStrictEqual(['po', 'doc', 'date', 'item', 'qty'].map((f) => name('receipts', f)), ['PO No', 'GRN No', 'Received Date', 'Item', 'Qty Received']);
});
ok('a file is told apart by its name or its headings', () => {
  assert.strictEqual(M.classify('Supplier invoices Oct.xlsx', ['a']), 'invoices');
  assert.strictEqual(M.classify('export (3).xlsx', PH), 'pos');
  assert.strictEqual(M.classify('PO list.csv', ['x']), 'pos');
  assert.strictEqual(M.classify('GRN.csv', ['x']), 'receipts');
  assert.strictEqual(M.classify('x.csv', RH), 'receipts');
  assert.strictEqual(M.classify('x.csv', ['a', 'b']), 'invoices');
});
ok('keys: supplier legal suffixes, invoice punctuation and a PO prefix do not make two things different', () => {
  assert.strictEqual(M.supplierKey('ABC Trading Sdn. Bhd.'), M.supplierKey('ABC trading sdn bhd'));
  assert.strictEqual(M.invKey('INV-0042 '), M.invKey('inv 0042'));
  assert.strictEqual(M.poKey('PO-1001'), M.poKey('1001'));
});

ok('invoices only: the same invoice number in the file twice is high, with the same or a different amount', () => {
  const r = run([['Supplier', 'Invoice No', 'Invoice Date', 'Amount'], ['A', 'I-1', '01/10/2026', 100], ['A', 'i1', '02/10/2026', 100], ['B', 'X9', '03/10/2026', 80], ['B', 'X9', '03/10/2026', 90]]);
  const d = of(r.report, 'duplicate-invoice');
  assert.ok(d.every((f) => f.level === 'high'));
  assert.deepStrictEqual(d.map((f) => f.row).sort(), [3, 5]);
  assert.ok(d.find((f) => f.row === 3).reason.includes('twice'));
  assert.ok(d.find((f) => f.row === 5).reason.includes('different amounts'));
});
ok('the same supplier, amount and nearly the same day under a new number is flagged; a month apart is not', () => {
  const r = run([['Supplier', 'Invoice No', 'Invoice Date', 'Amount'], ['A', 'I-1', '01/10/2026', 500], ['A', 'I-2', '01/10/2026', 500], ['A', 'I-3', '04/10/2026', 500], ['A', 'I-4', '04/11/2026', 500], ['B', 'Z', '01/10/2026', 20], ['B', 'Y', '01/10/2026', 20]]);
  const l = of(r.report, 'lookalike-invoice');
  assert.deepStrictEqual(l.map((f) => [f.row, f.level]).sort(), [[3, 'medium'], [4, 'low']]);
});
ok('a lookalike against the same PO is high, and the findings that only repeat it are dropped', () => {
  const inv = [IH, ['A', 'I-1', '05/10/2026', 'PO1', 'Linen', 1, 4850, 4850], ['A', 'I-1A', '07/10/2026', 'PO1', 'Linen', 1, 4850, 4850]];
  const pos = [PH, ['PO1', '01/10/2026', 'A', 'Linen', 1, 4850, 4850]];
  const r = run(inv, pos, [RH, ['G1', '03/10/2026', 'PO1', 'Linen', 1]]).report;
  assert.deepStrictEqual(r.flags.map((f) => [f.check, f.level]), [['lookalike-invoice', 'high']]);
  assert.strictEqual(r.atRisk, 4850);
});
ok('price: the same item dearer from one supplier, and a price that crept up three times', () => {
  const r = run([IH,
    ['A', 'I1', '01/09/2026', '', 'Chicken', 100, 9, 900], ['A', 'I2', '01/10/2026', '', 'Chicken', 100, 9.5, 950], ['A', 'I3', '01/11/2026', '', 'Chicken', 100, 10.5, 1050],
    ['B', 'J1', '01/10/2026', '', 'chicken', 100, 8.5, 850]]).report;
  assert.strictEqual(r.savings.cheaper.length, 1);
  assert.strictEqual(r.savings.cheaper[0].best.supplier, 'B');
  assert.strictEqual(r.savings.cheaper[0].others[0].supplier, 'A');
  assert.strictEqual(r.savings.cheaper[0].others[0].saving, 350);                       // A paid RM 2,900 for 300; at B's RM 8.50 that is RM 2,550
  assert.strictEqual(r.savings.creep.length, 1);
  assert.deepStrictEqual([r.savings.creep[0].from, r.savings.creep[0].to, r.savings.creep[0].pct], [9, 10.5, 17]);
  assert.strictEqual(r.savings.creep[0].extra, 50 + 150);                                 // (9.5 - 9) x 100 + (10.5 - 9) x 100
});

const PO = [PH, ['PO1', '01/10/2026', 'Alpha Sdn Bhd', 'Cooking oil', 24, 112, 2688], ['PO2', '01/10/2026', 'Beta', 'Eggs', 200, 11, 2200], ['PO3', '10/10/2026', 'Gamma', 'Filter', 6, 185, 1110]];
ok('with POs: no PO (medium from RM 1,000, low below), a PO that is not in the list, the PO of another supplier, an invoice before its PO', () => {
  const r = run([IH, ['Alpha', 'A1', '05/10/2026', '', 'x', 1, 1500, 1500], ['Alpha', 'A2', '05/10/2026', '', 'x', 1, 200, 200], ['Beta', 'B1', '05/10/2026', 'PO-77', 'x', 1, 10, 10], ['Alpha', 'A3', '05/10/2026', 'PO2', 'Eggs', 200, 11, 2200],
    ['Gamma', 'G1', '05/10/2026', 'PO3', 'Filter', 6, 185, 1110]], PO).report;
  assert.deepStrictEqual(of(r, 'no-po').map((f) => [f.row, f.level]).sort(), [[2, 'medium'], [3, 'low']]);
  assert.deepStrictEqual(of(r, 'po-not-found').map((f) => f.po), ['PO-77']);
  assert.deepStrictEqual(of(r, 'supplier-mismatch').map((f) => f.row), [5]);
  assert.deepStrictEqual(of(r, 'invoice-before-po').map((f) => f.row), [6]);
});
ok('invoiced over the PO: the running total decides which invoice takes it over, tolerance 1%', () => {
  const pos = [['PO No', 'PO Date', 'Supplier', 'Amount'], ['PO9', '01/10/2026', 'A', 1000]];
  const inv = [['Supplier', 'Invoice No', 'Invoice Date', 'PO No', 'Amount'], ['A', 'I1', '02/10/2026', 'PO9', 600], ['A', 'I2', '03/10/2026', 'PO9', 405], ['A', 'I3', '04/10/2026', 'PO9', 300]];
  const f = of(run(inv, pos).report, 'over-po');
  assert.deepStrictEqual(f.map((x) => [x.invoice, x.amount]), [['I3', 300]]);                 // I2 brings it to RM 1,005: inside the RM 10 tolerance
  const within = run([inv[0], ['A', 'I1', '02/10/2026', 'PO9', 600], ['A', 'I2', '03/10/2026', 'PO9', 405.5]], pos).report;        // RM 5.50 over: still inside the 1% tolerance (RM 10)
  assert.strictEqual(of(within, 'over-po').length, 0);
});
ok('price above the PO, with the extra cost; an item the PO does not list; wording that differs a little still matches', () => {
  const r = run([IH, ['Alpha', 'A1', '05/10/2026', 'PO1', 'Cooking oil', 24, 128, 3072], ['Alpha', 'A2', '05/10/2026', 'PO1', 'Mystery item', 1, 50, 50], ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs grade B tray', 100, 11, 1100]], PO).report;
  const p = of(r, 'price-variance');
  assert.deepStrictEqual(p.map((f) => [f.row, f.amount, f.level]), [[2, 384, 'high']]);
  assert.ok(/14% more/.test(p[0].reason));
  assert.deepStrictEqual(of(r, 'item-not-on-po').map((f) => f.row), [3]);
  assert.strictEqual(of(r, 'price-variance').length, 1, 'the eggs line matched "Eggs" and was at the PO price');
  assert.strictEqual(of(r, 'over-po').length, 0, 'the price finding already explains going over the PO');
});
ok('goods received: billed for more than was delivered (running, by item) and nothing delivered at all', () => {
  const inv = [IH, ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs', 120, 11, 1320], ['Beta', 'B2', '09/10/2026', 'PO2', 'Eggs', 80, 11, 880], ['Gamma', 'G1', '12/10/2026', 'PO3', 'Filter', 6, 185, 1110]];
  const rec = [RH, ['G1', '03/10/2026', 'PO2', 'Eggs', 180]];
  const r = run(inv, PO, rec).report;
  assert.deepStrictEqual(of(r, 'billed-not-received').map((f) => [f.invoice, f.amount, f.level]), [['B2', 220, 'high']]);
  assert.deepStrictEqual(of(r, 'no-delivery').map((f) => [f.invoice, f.amount]), [['G1', 1110]]);
});
ok('with POs but no deliveries: more billed than ordered is medium', () => {
  const r = run([IH, ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs', 230, 11, 2530]], PO).report;
  assert.deepStrictEqual(of(r, 'qty-over-ordered').map((f) => [f.amount, f.level]), [[330, 'medium']]);
  assert.ok(r.notes.some((n) => /goods-received/.test(n)));
});
ok('an invoice sent twice is one finding, not also "over the PO" and "not received"', () => {
  const inv = [IH, ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs', 200, 11, 2200], ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs', 200, 11, 2200]];
  const r = run(inv, PO, [RH, ['G1', '03/10/2026', 'PO2', 'Eggs', 200]]).report;
  assert.deepStrictEqual(r.flags.map((f) => f.check), ['duplicate-invoice']);
  assert.strictEqual(r.atRisk, 2200);
});
ok('a copied line does not also make the original look over-billed', () => {
  const inv = [IH, ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs', 100, 11, 1100], ['Beta', 'B1', '05/10/2026', 'PO2', 'Eggs', 100, 11, 1100], ['Beta', 'B2', '08/10/2026', 'PO2', 'Eggs', 80, 11, 880]];
  const r = run(inv, PO, [RH, ['G1', '03/10/2026', 'PO2', 'Eggs', 180]]).report;
  assert.deepStrictEqual(r.flags.map((f) => f.check), ['duplicate-invoice']);
});
ok('e-invoice references are only checked when the file has that column', () => {
  const none = run([IH, ['A', 'I1', '05/10/2026', '', 'x', 1, 10, 10]]).report;
  assert.ok(!of(none, 'no-einvoice').length);
  const has = run([IH.concat('e-Invoice UUID'), ['A', 'I1', '05/10/2026', '', 'x', 1, 10, 10, ''], ['A', 'I2', '05/10/2026', '', 'x', 1, 10, 10, 'ABC']]).report;
  assert.deepStrictEqual(of(has, 'no-einvoice').map((f) => f.invoice), ['I1']);
});
ok('rows that cannot be used are counted: no supplier, no invoice number, credit notes, total rows, bad dates', () => {
  const r = run([['Supplier', 'Invoice No', 'Invoice Date', 'Amount'], ['', 'I1', '01/10/2026', 10], ['A', '', '01/10/2026', 10], ['A', 'I3', '01/10/2026', -10], ['A', 'I4', 'soon', 10], ['Total', '', '', 99], ['A', 'I6', '01/10/2026', 10]]);
  assert.deepStrictEqual([r.inv.skipped.noSupplier, r.inv.skipped.noInvoice, r.inv.skipped.credit, r.inv.skipped.noDate, r.inv.skipped.totals, r.inv.rows.length], [1, 1, 1, 1, 1, 1]);
});

ok('the sample: every planted problem is found once and the right money is at stake', () => {
  const s = M.sample(NOW);
  const o = {}; ['invoices', 'pos', 'receipts'].forEach((k) => { o[k] = { data: s[k], map: M.guess(s[k], M.FIELDS[k]) }; });
  assert.ok(Object.values(o.invoices.map).every((v) => v >= 0), 'all invoice columns found');
  assert.deepStrictEqual(Object.keys(o.receipts.map).filter((k) => o.receipts.map[k] < 0), ['date', 'unit'].filter((k) => o.receipts.map[k] < 0));
  const r = M.run(o).report;
  const by = (c) => of(r, c);
  assert.strictEqual(by('duplicate-invoice').length, 1);
  assert.strictEqual(by('lookalike-invoice').length, 1);
  assert.strictEqual(by('lookalike-invoice')[0].level, 'high');
  assert.deepStrictEqual(by('price-variance').map((f) => f.amount), [384]);
  assert.deepStrictEqual(by('billed-not-received').map((f) => f.amount).sort((a, b) => a - b), [224, 370]);
  assert.strictEqual(by('no-po').length, 1);
  assert.strictEqual(by('po-not-found').length, 1);
  assert.strictEqual(by('no-delivery').length, 1);
  assert.strictEqual(by('invoice-before-po').length, 1);
  assert.strictEqual(by('over-po').length, 0);
  assert.strictEqual(r.counts.high, 5);
  assert.strictEqual(r.flaggedInvoices, 8);
  assert.strictEqual(r.atRisk, 16274);
  assert.strictEqual(r.savings.cheaper[0].saving, 810);
  assert.deepStrictEqual(r.savings.creep.map((c) => c.supplier).sort(), ['Kajang Fresh Poultry Sdn Bhd', 'Minyak Emas Enterprise']);
  assert.strictEqual(r.totals.suppliers, 10);
  assert.deepStrictEqual(M.sample(NOW).invoices.rows.slice(0, 5), s.invoices.rows.slice(0, 5), 'the same every time');
});
ok('the exports: findings with the row and the amount, and the savings', () => {
  const s = M.sample(NOW);
  const o = {}; ['invoices', 'pos', 'receipts'].forEach((k) => { o[k] = { data: s[k], map: M.guess(s[k], M.FIELDS[k]) }; });
  const r = M.run(o).report;
  const rows = M.csvRows(r);
  assert.deepStrictEqual(rows[0].slice(0, 3), ['Level', 'Check', 'Supplier']);
  assert.strictEqual(rows.length, 1 + r.flags.length + 3);
  assert.deepStrictEqual(rows[rows.length - 1].slice(0, 1).concat(rows[rows.length - 1][7]), ['At stake on high and medium findings', '16274.00']);
  const sv = M.savingsRows(r);
  assert.strictEqual(sv.length, 1 + r.savings.cheaper.reduce((a, c) => a + c.others.length, 0) + r.savings.creep.length);
});
console.log('match tests passed');
