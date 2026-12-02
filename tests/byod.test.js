/* node tests/byod.test.js - Flow Audit, "bring your own data" (js/byod.js): matching columns, rows into claims, the report, and the made-up sample */
'use strict';
const assert = require('assert');
const T = require('../js/tabular.js');
const A = require('../js/audit.js');
const B = require('../js/byod.js');
const ok = (name, fn) => { fn(); console.log('ok  ' + name); };

const table = (rows) => T.toTable(rows);
const NOW = new Date(2026, 11, 2);                         // 2 Dec 2026, so the sample covers Sep, Oct and Nov

ok('columns are matched from English headings, in any order, and extra columns are left alone', () => {
  const t = table([['Status', 'Merchant Name', 'Claimant', 'Expense Category', 'Amount (RM)', 'Receipt Number', 'Transaction Date', 'Approved By'],
    ['Paid', 'Kopitiam', 'Ali Tan', 'Meals', '12.50', 'R1', '03/10/2026', 'Boss'], ['Paid', 'Shell', 'Siti', 'Petrol', '60.00', 'R2', '04/10/2026', 'Boss']]);
  const m = B.guess(t, B.CLAIM_FIELDS);
  const name = (k) => t.headers[m[k]];
  assert.strictEqual(name('person'), 'Claimant');
  assert.strictEqual(name('date'), 'Transaction Date');
  assert.strictEqual(name('amount'), 'Amount (RM)');
  assert.strictEqual(name('category'), 'Expense Category');
  assert.strictEqual(name('shop'), 'Merchant Name');
  assert.strictEqual(name('receipt'), 'Receipt Number');
  assert.strictEqual(m.month, -1);
  assert.strictEqual(m.litres, -1);
});
ok('columns are matched from Bahasa Melayu headings', () => {
  const t = table([['Nama Pekerja', 'Tarikh', 'Jenis Tuntutan', 'Butiran', 'No Resit', 'Jumlah (RM)'], ['Ali', '03/10/2026', 'Makan', 'Kedai Kopi', 'A1', '12.50'], ['Siti', '04/10/2026', 'Minyak', 'Shell', 'A2', '60']]);
  const m = B.guess(t, B.CLAIM_FIELDS);
  assert.deepStrictEqual([m.person, m.date, m.category, m.shop, m.receipt, m.amount], [0, 1, 2, 3, 4, 5]);
});
ok('a submitted date or an approved amount is not taken for the receipt date and the claim amount; a heading-less date column is still found', () => {
  const t = table([['Employee', 'Submitted Date', 'Approved Amount', 'Amount', 'Col'], ['Ali', '01/11/2026', '12', '12.50', '03/10/2026'], ['Siti', '01/11/2026', '60', '60.00', '04/10/2026'], ['Bob', '01/11/2026', '9', '9.00', '05/10/2026']]);
  const m = B.guess(t, B.CLAIM_FIELDS);
  assert.strictEqual(t.headers[m.amount], 'Amount');
  assert.strictEqual(m.date, 4);
});
ok('the leave export is matched too, including a date range written From / To', () => {
  const t = table([['Employee', 'Leave Type', 'From', 'To', 'Days'], ['Ali', 'Annual Leave', '20/10/2026', '22/10/2026', 3], ['Siti', 'MC', '08/10/2026', '08/10/2026', 1]]);
  const m = B.guess(t, B.LEAVE_FIELDS);
  assert.deepStrictEqual([m.person, m.start, m.end, m.type], [0, 2, 3, 1]);
  const l = B.buildLeave(t, m);
  assert.deepStrictEqual(l.leave.map((v) => [v.claimant, v.type, v.start, v.end]), [['Ali', 'annual', '2026-10-20', '2026-10-22'], ['Siti', 'sick', '2026-10-08', '2026-10-08']]);
});

ok('rows become one claim per person and month; line numbers are the file\'s row numbers; total, credit and blank-amount rows are left out and counted', () => {
  const t = table([['Name', 'Date', 'Type', 'Shop', 'Receipt', 'Amount'],
    ['Ali Tan', '03/10/2026', 'Meals', 'Kopitiam', 'R1', 'RM 12.50'], ['ali tan', '25/10/2026', 'Parking', 'MBSJ', '', '4'], ['Ali Tan', '02/11/2026', 'Meals', 'Kopitiam', 'R3', '1,200.00'],
    ['Siti', '04/10/2026', 'Petrol', 'Shell', 'R4', '(5.00)'], ['Siti', '05/10/2026', 'Petrol', 'Shell', 'R5', ''], ['Siti', '', 'Petrol', 'Shell', 'R6', '9'], ['', '05/10/2026', 'x', 'y', 'R7', '9'],
    ['Total', '', '', '', '', '1,211.50']]);
  const m = B.guess(t, B.CLAIM_FIELDS);
  const r = B.buildClaims(t, m);
  assert.deepStrictEqual(r.claims.map((c) => [c.id, c.claimant, c.monthLabel, c.lines.length, c.total]), [['2026-10_ali-tan', 'Ali Tan', 'October 2026', 2, 16.5], ['2026-11_ali-tan', 'Ali Tan', 'November 2026', 1, 1200]]);
  assert.deepStrictEqual(r.claims[0].lines.map((l) => l.no), [2, 3]);                         // rows 2 and 3 of the file
  assert.deepStrictEqual(r.skipped, { noDate: 1, noAmount: 1, credit: 1, noPerson: 1, totals: 1 });
  assert.strictEqual(r.used, 3);
  assert.strictEqual(r.total, 1216.5);
});
ok('a claim month column groups the lines; a bare month name takes the year of the date', () => {
  const t = table([['Name', 'Date', 'Amount', 'Month'], ['Ali', '30/09/2026', '10', 'October'], ['Ali', '02/10/2026', '20', 'Oct 2026'], ['Ali', '03/11/2026', '30', '']]);
  const r = B.buildClaims(t, { person: 0, date: 1, amount: 2, month: 3 });
  assert.deepStrictEqual(r.claims.map((c) => [c.month, c.lines.length]), [['2026-10', 2], ['2026-11', 1]]);
});
ok('a file written month first is read month first when a date proves it; without a person column everyone is "All staff"', () => {
  const t = table([['Date', 'Amount'], ['10/25/2026', '10'], ['10/05/2026', '20']]);
  const r = B.buildClaims(t, { date: 0, amount: 1, person: -1 });
  assert.deepStrictEqual(r.claims.map((c) => [c.claimant, c.month, c.lines.map((l) => l.date)]), [['All staff', '2026-10', ['2026-10-25', '2026-10-05']]]);
});
ok('litres count only on fuel lines read from a litres column', () => {
  const t = table([['Name', 'Date', 'Type', 'Amount', 'Litres'], ['Ali', '03/10/2026', 'Petrol', '60', '29.3'], ['Ali', '03/10/2026', 'Meals', '60', '5']]);
  const r = B.buildClaims(t, { person: 0, date: 1, category: 2, amount: 3, litres: 4 });
  assert.strictEqual(r.claims[0].lines[0].litres, 29.3);
  assert.strictEqual(r.claims[0].lines[1].litres, undefined);
});

ok('the sample: its columns are all found and nothing is skipped', () => {
  const s = B.sample(NOW);
  const m = B.guess(s.claims, B.CLAIM_FIELDS);
  assert.deepStrictEqual(Object.keys(m).filter((k) => m[k] < 0), ['month']);
  const r = B.buildClaims(s.claims, m, { sample: true });
  assert.deepStrictEqual(r.skipped, { noDate: 0, noAmount: 0, credit: 0, noPerson: 0, totals: 0 });
  assert.strictEqual(r.used, s.claims.rows.length);
  assert.ok(r.claims.length >= 14 * 3 && r.claims.every((c) => c.sample));
  assert.ok(r.claims.every((c) => /^2026-(09|10|11)$/.test(c.month)));
  assert.deepStrictEqual(B.sample(NOW).claims.rows.slice(0, 20), s.claims.rows.slice(0, 20));       // the same every time
  const lm = B.guess(s.leave, B.LEAVE_FIELDS);
  assert.deepStrictEqual(Object.values(lm).slice(0, 4), [0, 2, 3, 1]);
});

const run = () => {
  const s = B.sample(NOW);
  const claims = B.buildClaims(s.claims, B.guess(s.claims, B.CLAIM_FIELDS), { sample: true }).claims;
  const leave = B.buildLeave(s.leave, B.guess(s.leave, B.LEAVE_FIELDS)).leave;
  return { claims, leave, rep: B.analyse(claims, leave, { hasReceiptColumn: true }) };
};
const flagsFor = (rep, check) => rep.audit.flags.filter((f) => f.check === check);

ok('the report finds what the sample has wrong on purpose', () => {
  const { rep } = run();
  const dup = flagsFor(rep, 'duplicate-receipt');
  assert.deepStrictEqual(dup.map((f) => f.staff).sort(), ['Aisyah Rahman', 'Daniel Lee', 'Daniel Lee', 'Jason Wong']);
  assert.ok(dup.every((f) => f.level === 'high' && /row \d+/.test(f.reason) && !/claim, line/.test(f.reason)), 'pointers name the file row');
  assert.deepStrictEqual(flagsFor(rep, 'duplicate-lookalike').map((f) => f.staff), ['Priya Nair', 'Priya Nair']);
  const leaveDay = flagsFor(rep, 'on-leave').filter((f) => ['Hafiz Ismail', 'Farah Zainal'].includes(f.staff));
  assert.deepStrictEqual(leaveDay.map((f) => f.category).sort(), ['Meals', 'Parking', 'Transport (Grab/Taxi)']);
  assert.ok(!flagsFor(rep, 'on-leave').some((f) => f.category === 'Medical' && f.staff === 'Farah Zainal'), 'the doctor on sick leave is fine');
  assert.ok(flagsFor(rep, 'big-amount').some((f) => f.staff === 'Michelle Tan' && f.amount === 1380));
  assert.deepStrictEqual(flagsFor(rep, 'fuel-math').map((f) => f.staff).sort(), ['Azlan Hamid', 'Ravi Chandran']);
  assert.ok(rep.audit.counts.high >= 4 && rep.audit.atRisk > 1500);
});
ok('the report: software tools, carbon, spend and people', () => {
  const { rep } = run();
  const names = rep.subs.tools.map((t) => t.name);
  assert.ok(names.includes('Canva') && names.includes('ChatGPT') && names.includes('Netflix'));
  assert.ok(rep.subs.insights.some((i) => i.kind === 'overlap' && i.tool === 'Canva'));
  assert.ok(rep.subs.insights.some((i) => i.kind === 'personal' && i.tool === 'Netflix'));
  assert.ok(rep.subs.insights.some((i) => i.kind === 'price-up' && i.tool === 'ChatGPT'));
  assert.ok(rep.carbon.kg > 0 && rep.carbon.slips > 5);
  assert.strictEqual(rep.spend[0].total >= rep.spend[1].total, true);
  assert.strictEqual(+rep.spend.reduce((a, s) => a + s.total, 0).toFixed(2), rep.totals.total);
  assert.strictEqual(rep.people.length, 14);
  assert.ok(rep.people[0].atRisk >= rep.people[1].atRisk, 'the people with the most to check come first');
  assert.strictEqual(rep.totals.people, 14);
  assert.strictEqual(rep.totals.firstMonth, '2026-09');
  assert.strictEqual(rep.totals.lastMonth, '2026-11');
});
ok('without a receipt column the missing-number flags are off and a note says why; without leave a note says that', () => {
  const claims = B.buildClaims(table([['Name', 'Date', 'Shop', 'Amount'], ['Ali', '03/10/2026', 'Kopitiam', '12.50'], ['Siti', '03/10/2026', 'Kopitiam', '12.50']]), { person: 0, date: 1, shop: 2, amount: 3 }).claims;
  const rep = B.analyse(claims, [], { hasReceiptColumn: false });
  assert.ok(!rep.audit.flags.some((f) => f.check === 'no-receipt-no'));
  assert.ok(rep.audit.flags.some((f) => f.check === 'duplicate-lookalike'), 'same shop, date and amount by two people is still found');
  assert.ok(rep.notes.some((n) => /receipt or invoice number column/.test(n)) && rep.notes.some((n) => /No leave file/.test(n)));
});
ok('a column that is mostly empty does not bury the report in missing-number flags', () => {
  const rows = [['Name', 'Date', 'Receipt', 'Amount']];
  for (let i = 0; i < 10; i++) rows.push(['Ali', `0${1 + (i % 9)}/10/2026`, i < 3 ? `R${i}` : '', String(10 + i)]);
  const t = table(rows);
  const rep = B.analyse(B.buildClaims(t, { person: 0, date: 1, receipt: 2, amount: 3 }).claims, [], { hasReceiptColumn: true });
  assert.ok(!rep.audit.flags.some((f) => f.check === 'no-receipt-no'));
  assert.ok(rep.notes.some((n) => /7 of 10 rows have no receipt number/.test(n)));
});
ok('the auditor\'s new options leave the dashboard\'s own behaviour alone: no option, same result as before', () => {
  const mk = (id, who, lines) => ({ id, claimant: who, month: '2026-10', monthLabel: 'Oct 2026', version: 1, total: 0, files: [], lines: lines.map((l, i) => Object.assign({ no: i + 1 }, l)) });
  const claims = [mk('a', 'Alex', [{ category: 'Toll', date: '2026-10-31', name: "Touch 'n Go", receiptNo: '1130739887', amount: 10 }, { category: 'Petrol', date: '2026-10-19', name: 'Shell', receiptNo: 'x77', amount: 50 }]),
    mk('b', 'Lim', [{ category: 'Toll', date: '2026-10-31', name: "Touch 'n Go", receiptNo: '1130739887', amount: 12 }])];
  const leave = [{ claimant: 'Alex', type: 'annual', start: '2026-10-19', end: '2026-10-19' }];
  const plain = A.run(claims, leave);
  assert.ok(!plain.flags.some((f) => f.check === 'duplicate-receipt') && !plain.flags.some((f) => f.check === 'on-leave'));          // toll shares a card number; fuel is allowed on leave days
  const generic = A.run(claims, leave, { statements: false, leaveKinds: 'all', rows: true });
  assert.ok(generic.flags.some((f) => f.check === 'duplicate-receipt' && /row 1/.test(f.reason)));
  assert.ok(generic.flags.some((f) => f.check === 'on-leave' && f.line === 2));
  assert.ok(!A.run(claims, leave, { skip: ['no-receipt-no'] }).flags.some((f) => f.check === 'no-receipt-no'));
  assert.strictEqual(A.run(claims, leave).flags.length, plain.flags.length, 'running with options does not leak into the next plain run');
});
ok('the template is a few rows the reader understands', () => {
  const rows = B.templateRows();
  const t = table(rows);
  const m = B.guess(t, B.CLAIM_FIELDS);
  assert.ok(['person', 'date', 'amount', 'category', 'shop', 'receipt', 'litres'].every((k) => m[k] >= 0));
  assert.strictEqual(B.buildClaims(t, m).used, 3);
});
console.log('byod tests passed');
