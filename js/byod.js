/* Flow Audit, "bring your own data": turns somebody else's expense export (columns of their own choosing) into the claims Flow already knows how to check,
   then runs the same auditor, software finder and carbon sum on them. Pure code, no page in it, so it can be tested in node (tests/byod.test.js).
     guess(data, FIELDS)      which column is which, from the headings (English and Malay) and from what the cells hold
     buildClaims(data, map)   rows -> claims (one per person and month); the line number of each line is its row number in the file
     buildLeave(data, map)    a leave export -> leave records, so claims on a leave day can be found
     analyse(claims, leave)   the report: flags, software & AI tools, carbon, spend, people
     sample()                 a made-up export with a few things wrong on purpose, and a leave export to go with it */
(function (root) {
  'use strict';
  const T = root.Tabular || (typeof require !== 'undefined' ? require('./tabular.js') : null);
  const A = root.Audit || (typeof require !== 'undefined' ? require('./audit.js') : null);
  const S = root.Subs || (typeof require !== 'undefined' ? require('./subs.js') : null);
  const C = root.Carbon || (typeof require !== 'undefined' ? require('./carbon.js') : null);

  const r2 = (n) => Math.round(n * 100) / 100;
  const pad = (n) => String(n).padStart(2, '0');
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const monthLabel = (m) => (/^\d{4}-\d{2}$/.test(m) ? `${MONTHS[+m.slice(5) - 1]} ${m.slice(0, 4)}` : m);
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
  const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const text = (v) => (v == null ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(r2(v))) : String(v).replace(/\s+/g, ' ').trim());

  /* ---------- which column is which ---------- */
  const PERSON = {
    strong: ['employee name', 'employee', 'staff name', 'staff', 'claimant', 'claimant name', 'name', 'requester', 'requested by', 'submitted by', 'claimed by', 'applicant', 'full name', 'nama', 'nama pekerja', 'nama staf', 'nama kakitangan', 'pekerja', 'kakitangan'],
    weak: ['name', 'employee', 'staff', 'claimant', 'nama', 'user'],
    bad: /\b(id|no|number|code|dept|department|approver|approved|manager|supervisor|email|designation|merchant|vendor|shop|supplier|payee|company|project|bank|account|cost centre|cost center)\b/,
  };
  const CLAIM_FIELDS = [
    { key: 'date', label: 'Date of the receipt', required: true, type: 'date',
      strong: ['date', 'expense date', 'transaction date', 'receipt date', 'date of expense', 'invoice date', 'claim date', 'tarikh', 'tarikh resit', 'trans date', 'txn date', 'bill date', 'purchase date'],
      weak: ['date', 'tarikh'], bad: /submit|approv|paid|payment|created|modified|updated|due|posted|reimburs|processed|period|leave/ },
    { key: 'amount', label: 'Amount (RM)', required: true, type: 'number',
      strong: ['amount', 'claim amount', 'claimed amount', 'total amount', 'amount rm', 'amount myr', 'rm', 'myr', 'total', 'jumlah', 'jumlah rm', 'amt', 'expense amount', 'gross amount', 'value', 'cost', 'price'],
      weak: ['amount', 'total', 'jumlah', 'amt'], bad: /\b(tax|gst|sst|balance|tip|rate|exchange|foreign|original|km|mileage|rebate|discount|per|approved|paid)\b/ },
    { key: 'person', label: 'Person who claimed', required: true, type: 'text', strong: PERSON.strong, weak: PERSON.weak, bad: PERSON.bad },
    { key: 'category', label: 'Type of expense', required: false, type: 'text',
      strong: ['category', 'expense category', 'expense type', 'claim type', 'type', 'expense item', 'claim category', 'jenis', 'jenis tuntutan', 'kategori', 'item', 'gl account', 'account name', 'account'],
      weak: ['category', 'type', 'jenis', 'kategori'], bad: /leave|payment|status|tax|receipt|approval|document|currency/ },
    { key: 'shop', label: 'Shop or description', required: false, type: 'text',
      strong: ['merchant', 'merchant name', 'vendor', 'vendor name', 'supplier', 'shop', 'payee', 'store', 'nama kedai', 'kedai', 'merchant vendor'],
      weak: ['description', 'details', 'remarks', 'particulars', 'narration', 'butiran', 'perihal', 'purpose', 'expense description', 'item description'], bad: /category|type|amount|date|status|approver|account|code/ },
    { key: 'receipt', label: 'Receipt or invoice no.', required: false, type: 'any',
      strong: ['receipt no', 'receipt number', 'receipt', 'receipt no.', 'invoice no', 'invoice number', 'invoice', 'reference no', 'reference number', 'reference', 'ref no', 'ref', 'no resit', 'nombor resit', 'resit', 'bill no', 'document no', 'doc no', 'voucher no', 'official receipt', 'or no', 'receipt id', 'transaction id', 'transaction no', 'txn id'],
      weak: ['receipt', 'invoice', 'resit', 'ref', 'voucher'], bad: /date|amount|status|claim\s*(no|id|number|ref)|approved|attach|image|photo|file|url|link|total/ },
    { key: 'month', label: 'Claim month', required: false, type: 'month',
      strong: ['claim month', 'month', 'claim period', 'period', 'bulan', 'claim for month', 'payroll month', 'for month'], weak: ['month', 'period', 'bulan'], bad: /date|amount|leave|total|payment/ },
    { key: 'litres', label: 'Litres (fuel)', required: false, type: 'number',
      strong: ['litres', 'liters', 'litre', 'liter', 'volume', 'fuel litres', 'fuel liters'], weak: ['litre', 'liter', 'litres', 'liters', 'volume'], bad: /price|rm|amount/ },
  ];
  const LEAVE_FIELDS = [
    { key: 'person', label: 'Person on leave', required: true, type: 'text', strong: PERSON.strong, weak: PERSON.weak, bad: PERSON.bad },
    { key: 'start', label: 'First day of leave', required: true, type: 'date',
      strong: ['start date', 'from date', 'from', 'leave from', 'start', 'date from', 'tarikh mula', 'mula', 'leave start', 'begin', 'leave date', 'date'], weak: ['start', 'from', 'mula', 'begin', 'date'], bad: /submit|approv|created|applied|apply/ },
    { key: 'end', label: 'Last day of leave', required: false, type: 'date',
      strong: ['end date', 'to date', 'to', 'leave to', 'end', 'date to', 'tarikh akhir', 'hingga', 'sehingga', 'leave end', 'until', 'tarikh tamat'], weak: ['end', 'to', 'hingga', 'until', 'tamat'], bad: /submit|approv|created|applied|apply/ },
    { key: 'type', label: 'Type of leave', required: false, type: 'text',
      strong: ['leave type', 'type', 'category', 'jenis cuti', 'jenis', 'kind', 'leave'], weak: ['leave', 'type', 'cuti', 'jenis'], bad: /date|day|balance|status|reason/ },
  ];

  const sampleOf = (data, i, n) => { const out = []; for (let r = 0; r < data.rows.length && out.length < (n || 200); r++) { const v = data.rows[r].cells[i]; if (!T.blank(v)) out.push(v); } return out; };
  const share = (vals, test) => (vals.length ? vals.filter(test).length / vals.length : 0);
  function headerScore(h, def) {
    const n = norm(h);
    if (!n || def.bad.test(n)) return 0;
    const has = (s) => (' ' + n + ' ').includes(' ' + s + ' ');
    if (def.strong.includes(n)) return 3;
    if (def.strong.some((s) => s.length > 3 && has(s))) return 2.4;
    if (def.weak.includes(n)) return 1.8;
    if (def.weak.some(has)) return 1.2;
    return 0;
  }
  /* -> { column index or -1 for each field } */
  function guess(data, fields) {
    const order = T.detectOrder(data.headers.flatMap((_, i) => sampleOf(data, i, 100)));
    const cols = data.headers.map((h, i) => ({ i, h, vals: sampleOf(data, i, 200) }));
    cols.forEach((c) => {
      c.dates = share(c.vals, (v) => !!T.parseDate(v, order));
      c.nums = share(c.vals, (v) => T.numeric(v) && !isNaN(T.parseAmount(v)));
      c.words = share(c.vals, (v) => typeof v === 'string' && !T.numeric(v));
      c.months = share(c.vals, (v) => !!T.parseMonth(v, 2000));
    });
    const fit = (def, c) => {
      if (def.type === 'date') return c.dates >= 0.6 ? 1 : 0.2;
      if (def.type === 'number') return c.nums >= 0.6 ? 1 : 0.2;
      if (def.type === 'month') return c.months >= 0.5 && c.dates < 0.5 ? 1 : 0.1;
      if (def.type === 'text') return c.words >= 0.5 ? 1 : 0.4;
      return 1;
    };
    const map = {}, used = new Set();
    fields.forEach((def) => {
      let best = -1, bestScore = 0;
      cols.forEach((c) => {
        if (used.has(c.i)) return;
        let s = headerScore(c.h, def) * fit(def, c);
        if (!s && def.key === 'date' && c.dates >= 0.85 && c.vals.length >= 3 && !def.bad.test(norm(c.h))) s = 0.9;      // no helpful heading, but the cells are all dates
        if (s > bestScore) { best = c.i; bestScore = s; }
      });
      map[def.key] = bestScore >= 0.85 ? best : -1;
      if (map[def.key] >= 0) used.add(best);
    });
    return map;
  }

  /* ---------- rows -> claims ---------- */
  const colOf = (map, k) => (map && Number.isInteger(map[k]) && map[k] >= 0 ? map[k] : -1);
  const FUEL = /petrol|fuel|diesel|minyak|ron\s?9[57]/i;

  function buildClaims(data, map, opts) {
    const o = opts || {};
    const get = (cells, k) => { const i = colOf(map, k); return i < 0 ? '' : cells[i]; };
    const order = T.detectOrder(data.rows.map((r) => get(r.cells, 'date')));
    const skipped = { noDate: 0, noAmount: 0, credit: 0, noPerson: 0, totals: 0 };
    const groups = new Map();
    let used = 0;
    data.rows.forEach((r) => {
      const c = r.cells;
      const person = text(get(c, 'person')) || (colOf(map, 'person') < 0 ? 'All staff' : '');
      const shop = text(get(c, 'shop')), category = text(get(c, 'category'));
      if (/^(grand\s+|sub\s*)?total\b|^jumlah\b/i.test(person) || /^(grand\s+|sub\s*)?total\b|^jumlah\b/i.test(shop) || /^(grand\s+|sub\s*)?total\b/i.test(category)) { skipped.totals++; return; }
      const date = T.parseDate(get(c, 'date'), order);
      if (!date) { skipped.noDate++; return; }
      const amount = T.parseAmount(get(c, 'amount'));
      if (!(amount > 0)) { if (amount < 0) skipped.credit++; else skipped.noAmount++; return; }
      if (!person) { skipped.noPerson++; return; }
      const month = T.parseMonth(get(c, 'month'), +date.slice(0, 4)) || date.slice(0, 7);
      const key = `${month}|${person.toLowerCase()}`;
      if (!groups.has(key)) groups.set(key, { id: `${month}_${slug(person)}`, claimant: person, month, monthLabel: monthLabel(month), lines: [] });
      const line = { no: r.no, category: category || 'Expense', date, name: shop, receiptNo: text(get(c, 'receipt')), amount: r2(amount) };
      const litres = T.parseAmount(get(c, 'litres'));
      if (litres > 0 && (FUEL.test(category) || FUEL.test(shop) || colOf(map, 'category') < 0)) line.litres = litres;
      if (FUEL.test(category) && /diesel/i.test(category + ' ' + shop)) line.fuel = 'diesel';
      groups.get(key).lines.push(line);
      used++;
    });
    const claims = Array.from(groups.values()).map((g) => Object.assign(g, {
      total: r2(g.lines.reduce((a, l) => a + l.amount, 0)), version: 1, status: 'new', files: [], sample: !!o.sample,
    })).sort((a, b) => a.month.localeCompare(b.month) || a.claimant.localeCompare(b.claimant));
    return { claims, skipped, used, total: r2(claims.reduce((a, c) => a + c.total, 0)), rows: data.rows.length };
  }

  const LEAVE_TYPE = [[/sick|\bmc\b|medical|sakit|hospital/i, 'sick'], [/annual|\bal\b|vacation|holiday|tahunan|cuti rehat/i, 'annual'], [/unpaid|\bul\b|tanpa gaji/i, 'unpaid'], [/personal|emergency|compassion|bereave|maternity|paternity|marriage|kecemasan/i, 'personal']];
  function buildLeave(data, map) {
    const get = (cells, k) => { const i = colOf(map, k); return i < 0 ? '' : cells[i]; };
    const order = T.detectOrder(data.rows.flatMap((r) => [get(r.cells, 'start'), get(r.cells, 'end')]));
    const leave = [], skipped = { noDate: 0, noPerson: 0 };
    data.rows.forEach((r) => {
      const person = text(get(r.cells, 'person'));
      const start = T.parseDate(get(r.cells, 'start'), order);
      let end = T.parseDate(get(r.cells, 'end'), order) || start;
      if (!person) { skipped.noPerson++; return; }
      if (!start) { skipped.noDate++; return; }
      if (end < start) end = start;
      const label = text(get(r.cells, 'type'));
      const hit = LEAVE_TYPE.find(([re]) => re.test(label));
      leave.push({ claimant: person, type: hit ? hit[1] : 'other', start, end, days: 0, typeLabel: label });
    });
    return { leave, skipped, rows: data.rows.length };
  }

  /* ---------- the report ---------- */
  function analyse(claims, leave, opts) {
    const o = opts || {};
    const notes = [];
    const lines = claims.reduce((a, c) => a + c.lines.length, 0);
    const noReceipt = claims.reduce((a, c) => a + c.lines.filter((l) => !l.receiptNo).length, 0);
    const skip = [];
    if (!o.hasReceiptColumn) { skip.push('no-receipt-no'); notes.push("There is no receipt or invoice number column, so Flow cannot spot the same receipt claimed twice by its number. It still compares shop, date and amount."); }
    else if (lines && noReceipt / lines > 0.4) { skip.push('no-receipt-no'); notes.push(`${noReceipt} of ${lines} rows have no receipt number, so missing numbers are not flagged one by one.`); }
    if (!(leave && leave.length)) notes.push('No leave file was added, so claims made on a leave day cannot be checked yet.');
    const audit = A.run(claims, leave || [], { skip, leaveKinds: 'all', statements: false, rows: true, bigBy: 'category' });
    const subs = S.find(claims);
    const carbon = C.summarise(claims);

    const spendBy = new Map();
    claims.forEach((c) => c.lines.forEach((l) => { const k = l.category.toLowerCase().replace(/\s+/g, ' '); const e = spendBy.get(k) || { name: l.category, total: 0, lines: 0 }; e.total += l.amount; e.lines++; spendBy.set(k, e); }));
    const total = r2(claims.reduce((a, c) => a + c.total, 0));
    const spend = Array.from(spendBy.values()).map((e) => ({ name: e.name, total: r2(e.total), lines: e.lines, share: total ? e.total / total : 0 })).sort((a, b) => b.total - a.total);

    const per = new Map();
    claims.forEach((c) => { const k = c.claimant.toLowerCase(); const e = per.get(k) || { name: c.claimant, lines: 0, total: 0, high: 0, medium: 0, low: 0, risk: new Map() }; e.lines += c.lines.length; e.total += c.total; per.set(k, e); });
    audit.flags.forEach((f) => {
      const e = per.get(String(f.staff).toLowerCase()); if (!e) return;
      e[f.level]++;
      if (f.level !== 'low' && !f.wholeClaim) e.risk.set(`${f.claimId}#${f.line}`, f.amount);
    });
    const people = Array.from(per.values()).map((e) => ({ name: e.name, lines: e.lines, total: r2(e.total), high: e.high, medium: e.medium, low: e.low,
      atRisk: r2(Array.from(e.risk.values()).reduce((a, n) => a + n, 0)) })).sort((a, b) => b.atRisk - a.atRisk || (b.high + b.medium) - (a.high + a.medium) || b.total - a.total);

    const months = Array.from(new Set(claims.map((c) => c.month))).sort();
    return { audit, subs, carbon, spend, people, notes, totals: { lines, claims: claims.length, people: per.size, total, firstMonth: months[0] || '', lastMonth: months[months.length - 1] || '' } };
  }

  /* ---------- spreadsheets to hand over ---------- */
  function templateRows() {
    return [['Employee Name', 'Expense Date', 'Expense Type', 'Merchant', 'Receipt No', 'Amount (RM)', 'Litres'],
      ['Aisyah Rahman', '03/10/2026', 'Petrol', 'Petronas Bangi', 'PB-104522', '60.00', '29.3'],
      ['Daniel Lee', '04/10/2026', 'Meals', 'Restoran Sri Melaka', 'RSM-1042', '38.00', ''],
      ['Priya Nair', '05/10/2026', 'Software & Subscriptions', 'Canva Pro', 'CNV-8812', '54.90', '']];
  }

  /* ---------- a made-up export, with a few things wrong on purpose ---------- */
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const STAFF = [['Aisyah Rahman', 'Front Office'], ['Daniel Lee', 'Sales & Marketing'], ['Priya Nair', 'Sales & Marketing'], ['Hafiz Ismail', 'F&B'], ['Michelle Tan', 'Sales & Marketing'], ['Ravi Chandran', 'Engineering'],
    ['Jason Wong', 'Finance'], ['Farah Zainal', 'Housekeeping'], ['Kumar Selvam', 'Engineering'], ['Elaine Ong', 'Front Office'], ['Azlan Hamid', 'Engineering'], ['Tan Mei Ling', 'Finance'],
    ['Syed Irfan', 'F&B'], ['Nurul Syafiqah', 'Housekeeping']];
  const KINDS = [
    { cat: 'Meals', w: 6, shops: ['Kopitiam Bangi', 'Restoran Sri Melaka', 'Secret Recipe Bangi', 'Nasi Kandar Pelita', 'Old Town White Coffee', 'Mamak Corner Kajang'], lo: 14, hi: 78, pre: 'R' },
    { cat: 'Petrol', w: 5, shops: ['Petronas Bangi', 'Shell Kajang', 'Caltex Semenyih', 'Petron Putrajaya'], lo: 40, hi: 90, pre: 'P', fuel: true },
    { cat: 'Parking', w: 3, shops: ['MBSJ Parking', 'Pavilion KL Parking', 'IOI City Mall Parking', 'Mydin Parking'], lo: 3, hi: 24, pre: 'PK' },
    { cat: 'Toll', w: 3, shops: ['PLUS Highway', 'LDP Toll', 'KESAS Toll'], lo: 2.4, hi: 22, pre: 'TL' },
    { cat: 'Transport (Grab/Taxi)', w: 3, shops: ['Grab', 'Grab', 'Bolt', 'Kajang Taxi'], lo: 9, hi: 58, pre: 'G' },
    { cat: 'Office Supplies', w: 2, shops: ['Popular Bookstore', 'Mydin Wholesale', 'Daiso Bangi', 'Lim Stationery'], lo: 12, hi: 140, pre: 'OS' },
    { cat: 'Staff Welfare', w: 1, shops: ['Mydin Wholesale', 'Giant Bangi', 'Econsave Kajang'], lo: 25, hi: 160, pre: 'SW' },
    { cat: 'Medical', w: 1, shops: ['Klinik Dr Lee', 'Klinik Putra Care', 'Guardian Bangi'], lo: 25, hi: 90, pre: 'MD' },
  ];
  function sample(now) {
    const rand = rng(20261210);
    const today = now || new Date();
    const mo = (back) => { const d = new Date(today.getFullYear(), today.getMonth() - back, 1); return { y: d.getFullYear(), m: d.getMonth() + 1 }; };
    const months = [mo(3), mo(2), mo(1)];
    const dd = (y, m, d) => `${pad(d)}/${pad(m)}/${y}`;
    const rows = [];
    let seq = 40000;
    const add = (staff, y, m, d, cat, shop, receipt, amount, litres) => rows.push({ staff, date: dd(y, m, d), cat, shop, receipt, amount, litres: litres || '' });
    const deptOf = Object.fromEntries(STAFF);
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const bag = KINDS.flatMap((k) => Array(k.w).fill(k));
    // the days each person is on leave in the sample leave file: the random lines keep off them, so the only claims on a leave day are the ones planted below
    const away = { 'Hafiz Ismail': [[months[2], 20, 22]], 'Farah Zainal': [[months[1], 8, 8]], 'Priya Nair': [[months[0], 3, 5]] };
    const onLeave = (name, y, m, d) => (away[name] || []).some(([mo, a, b]) => mo.y === y && mo.m === m && d >= a && d <= b);
    STAFF.forEach(([name]) => months.forEach(({ y, m }) => {
      const n = 4 + Math.floor(rand() * 5);
      for (let i = 0; i < n; i++) {
        const k = pick(bag);
        let day = 1 + Math.floor(rand() * 27);
        while (onLeave(name, y, m, day)) day = 1 + (day % 27);
        const amount = Math.round((k.lo + rand() * (k.hi - k.lo)) * 20) / 20;
        const receipt = rand() < 0.07 ? '' : `${k.pre}-${++seq}`;
        const litres = k.fuel && rand() < 0.6 ? Math.round(amount / (1.99 + rand() * 0.06) * 100) / 100 : '';
        add(name, y, m, day, k.cat, pick(k.shops), receipt, amount, litres);
      }
    }));
    const [m1, m2, m3] = [months[0], months[1], months[2]];          // three, two and one month ago
    // software: the same tools paid by several people, every month
    months.forEach(({ y, m }, i) => {
      ['Priya Nair', 'Jason Wong', 'Elaine Ong'].forEach((n, j) => add(n, y, m, 2 + j, 'Software & Subscriptions', 'Canva Pro', `CNV-${8800 + i * 10 + j}`, 54.9));
      add('Daniel Lee', y, m, 6, 'Software & Subscriptions', 'OpenAI ChatGPT Plus', `CGP-${1000 + i}`, i === 2 ? 94.5 : 79);
      add('Kumar Selvam', y, m, 7, 'Software & Subscriptions', 'OpenAI ChatGPT Plus', `CGP-${2000 + i}`, 94.5);
      add('Jason Wong', y, m, 9, 'Other', 'Netflix', `NFX-${3000 + i}`, 54.9);
    });
    // a receipt claimed by two people, and by one person in two months
    add('Aisyah Rahman', m3.y, m3.m, 12, 'Staff Welfare', 'Mydin Wholesale', 'MY-558210', 148.6);
    add('Jason Wong', m3.y, m3.m, 12, 'Staff Welfare', 'Mydin Wholesale', 'MY-558210', 148.6);
    add('Daniel Lee', m2.y, m2.m, 18, 'Meals', 'Secret Recipe Bangi', 'SR-70419', 96.3);
    add('Daniel Lee', m3.y, m3.m, 9, 'Meals', 'Secret Recipe Bangi', 'SR-70419', 96.3);
    // the same purchase twice with different receipt numbers
    add('Priya Nair', m3.y, m3.m, 21, 'Meals', 'Kopitiam Bangi', 'K-1180', 42.5);
    add('Priya Nair', m3.y, m3.m, 21, 'Meals', 'Kopitiam Bangi', 'K-1181', 42.5);
    // claims on days of leave (the doctor on sick leave is fine)
    add('Hafiz Ismail', m3.y, m3.m, 21, 'Meals', 'Restoran Nasi Kandar Pelita', 'NK-5521', 38);
    add('Hafiz Ismail', m3.y, m3.m, 20, 'Transport (Grab/Taxi)', 'Grab', 'G-90311', 24.6);
    add('Farah Zainal', m2.y, m2.m, 8, 'Parking', 'Pavilion KL Parking', 'PK-3310', 12);
    add('Farah Zainal', m2.y, m2.m, 8, 'Medical', 'Klinik Dr Lee', 'MD-9921', 55);
    // one far above the usual, and fuel that does not add up
    add('Michelle Tan', m3.y, m3.m, 25, 'Meals', 'Hotel Concorde Lounge', 'HC-20884', 1380);
    add('Ravi Chandran', m2.y, m2.m, 14, 'Petrol', 'Petronas Bangi', 'P-77120', 120, 18);
    add('Azlan Hamid', m3.y, m3.m, 5, 'Petrol', 'Shell Kajang', 'P-77310', 60, 52.5);
    // a claim two months apart is not odd; keep the rows in date order like an export would
    rows.sort((a, b) => a.date.slice(6).localeCompare(b.date.slice(6)) || a.date.slice(3, 5).localeCompare(b.date.slice(3, 5)) || a.date.slice(0, 2).localeCompare(b.date.slice(0, 2)));
    const headers = ['Employee Name', 'Department', 'Expense Date', 'Expense Type', 'Merchant', 'Receipt No', 'Amount (RM)', 'Litres', 'Status'];
    const claims = { name: 'Sample claims (made up).xlsx', headers, headerRow: 1, rows: rows.map((r, i) => ({ no: i + 2, cells: [r.staff, deptOf[r.staff] || '', r.date, r.cat, r.shop, r.receipt, r.amount >= 1000 ? r.amount.toLocaleString('en-US', { minimumFractionDigits: 2 }) : r.amount.toFixed(2), r.litres, i % 3 ? 'Paid' : 'Approved'] })) };
    const lv = [['Hafiz Ismail', 'Annual Leave', dd(m3.y, m3.m, 20), dd(m3.y, m3.m, 22), 3], ['Farah Zainal', 'Sick Leave (MC)', dd(m2.y, m2.m, 8), dd(m2.y, m2.m, 8), 1],
      ['Priya Nair', 'Annual Leave', dd(m1.y, m1.m, 3), dd(m1.y, m1.m, 5), 3]];
    const leave = { name: 'Sample leave (made up).xlsx', headers: ['Employee', 'Leave Type', 'From', 'To', 'Days'], headerRow: 1, rows: lv.map((r, i) => ({ no: i + 2, cells: r })) };
    return { claims, leave };
  }

  const api = { CLAIM_FIELDS, LEAVE_FIELDS, guess, buildClaims, buildLeave, analyse, templateRows, sample, monthLabel };
  root.Byod = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
