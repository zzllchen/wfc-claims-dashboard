/* Flow's supplier invoice matcher: purchase orders, goods received and supplier invoices, from somebody else's exports, checked against each other.
   Pure code (no page), so it runs in node (tests/match.test.js). Everything works from what the files hold:
     invoices only            duplicates (the same invoice twice, or re-sent under a new number), prices that crept up, the same item cheaper from another supplier
     + purchase orders        no PO, PO not found, invoiced over the PO, supplier is not the PO's, item not on the PO, price above the PO, invoice before the PO
     + goods received         billed for more than was delivered, nothing delivered at all
   Every finding names the row in the person's own file and an amount "at stake" (what might be overpaid or unsupported). Findings are things to query with
   the supplier, never a verdict. */
(function (root) {
  'use strict';
  const T = root.Tabular || (typeof require !== 'undefined' ? require('./tabular.js') : null);
  const B = root.Byod || (typeof require !== 'undefined' ? require('./byod.js') : null);

  const r2 = (n) => Math.round(n * 100) / 100;
  const pad = (n) => String(n).padStart(2, '0');
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const money = (n) => 'RM ' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const niceDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? `${+iso.slice(8)} ${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '');
  const text = (v) => (v == null ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(r2(v))) : String(v).replace(/\s+/g, ' ').trim());
  const dayNo = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
  const LEVELS = ['high', 'medium', 'low'];

  const CHECK = {
    'duplicate-invoice': 'Same invoice twice',
    'lookalike-invoice': 'Looks like the same invoice re-sent',
    'no-po': 'No purchase order',
    'po-not-found': 'Purchase order not found',
    'supplier-mismatch': "Not the PO's supplier",
    'over-po': 'Invoiced over the PO',
    'item-not-on-po': 'Item not on the PO',
    'price-variance': 'Price above the PO',
    'billed-not-received': 'Billed for more than was received',
    'no-delivery': 'Nothing received for this PO',
    'qty-over-ordered': 'More billed than ordered',
    'invoice-before-po': 'Invoice before the PO',
    'no-einvoice': 'No e-invoice reference',
  };

  /* ---------- which column is which ---------- */
  const SUPPLIER = { strong: ['supplier', 'supplier name', 'vendor', 'vendor name', 'creditor', 'payee', 'pembekal', 'nama pembekal', 'company', 'merchant'], weak: ['supplier', 'vendor', 'creditor', 'pembekal'], bad: /\b(code|id|no|number|address|email|phone|bank|contact|invoice)\b/ };
  const PO_REF = { strong: ['po no', 'po number', 'po', 'purchase order', 'purchase order no', 'purchase order number', 'po ref', 'po reference', 'po reference no', 'order no', 'order number', 'po', 'nombor po', 'no po'], weak: ['po', 'purchase order'], bad: /date|amount|total|status|line|item|price/ };
  const ITEM = { strong: ['item description', 'item', 'item name', 'description', 'product', 'material', 'goods', 'barang', 'perihal', 'particulars', 'details'], weak: ['item', 'description', 'product', 'barang'], bad: /code|no\b|number|price|amount|qty|quantity|date|status/ };
  const UNIT = { strong: ['uom', 'unit of measure', 'unit of measurement', 'unit', 'satuan'], weak: ['uom', 'unit'], bad: /price|cost|rate|amount|qty|quantity|total/ };
  const DATE = (strong, bad) => ({ strong, weak: ['date', 'tarikh'], bad: bad || /due|paid|payment|received|created|posted|approved|delivery|expected/ });
  const INVOICE_FIELDS = [
    Object.assign({ key: 'supplier', label: 'Supplier', required: true, type: 'text' }, SUPPLIER),
    { key: 'invoice', label: 'Invoice number', required: true, type: 'any', strong: ['invoice no', 'invoice number', 'invoice', 'inv no', 'inv', 'bill no', 'bill number', 'supplier invoice', 'supplier invoice no', 'document no', 'doc no', 'no invois', 'nombor invois'], weak: ['invoice', 'inv', 'bill'], bad: /date|amount|total|status|po\b|purchase|order|e invoice|einvoice|uuid|lhdn|myinvois|irbm/ },
    { key: 'amount', label: 'Amount (RM)', required: true, type: 'number', strong: ['amount', 'invoice amount', 'total', 'total amount', 'invoice total', 'line amount', 'line total', 'net amount', 'gross amount', 'amount rm', 'jumlah', 'jumlah rm', 'amt', 'value'], weak: ['amount', 'total', 'jumlah', 'amt'], bad: /tax|gst|sst|balance|paid|outstanding|unit|price|rate|qty|quantity|discount|due/ },
    Object.assign({ key: 'date', label: 'Invoice date', required: true, type: 'date' }, DATE(['invoice date', 'date', 'bill date', 'tarikh', 'tarikh invois', 'doc date', 'document date'])),
    Object.assign({ key: 'po', label: 'PO number', required: false, type: 'any' }, PO_REF),
    Object.assign({ key: 'item', label: 'Item or description', required: false, type: 'text' }, ITEM),
    { key: 'qty', label: 'Quantity', required: false, type: 'number', strong: ['qty', 'quantity', 'qty invoiced', 'invoiced qty', 'kuantiti', 'units', 'no of units'], weak: ['qty', 'quantity', 'kuantiti'], bad: /received|ordered|price|amount|balance/ },
    { key: 'price', label: 'Unit price', required: false, type: 'number', strong: ['unit price', 'price', 'unit cost', 'rate', 'harga', 'harga seunit', 'price per unit', 'cost per unit'], weak: ['price', 'rate', 'harga', 'unit cost'], bad: /total|amount|tax|line/ },
    Object.assign({ key: 'unit', label: 'Unit (kg, box...)', required: false, type: 'text' }, UNIT),
    { key: 'einv', label: 'e-Invoice reference', required: false, type: 'any', strong: ['e invoice', 'einvoice', 'e invoice no', 'e invoice number', 'e invoice uuid', 'myinvois', 'uuid', 'lhdn', 'irbm', 'e invoice ref'], weak: ['e invoice', 'einvoice', 'uuid', 'myinvois', 'lhdn'], bad: /date|amount|status/ },
  ];
  const PO_FIELDS = [
    Object.assign({ key: 'po', label: 'PO number', required: true, type: 'any' }, PO_REF),
    Object.assign({ key: 'supplier', label: 'Supplier', required: false, type: 'text' }, SUPPLIER),
    Object.assign({ key: 'date', label: 'PO date', required: false, type: 'date' }, DATE(['po date', 'order date', 'date', 'tarikh', 'tarikh po', 'created date', 'issue date'])),
    Object.assign({ key: 'item', label: 'Item or description', required: false, type: 'text' }, ITEM),
    { key: 'qty', label: 'Quantity ordered', required: false, type: 'number', strong: ['qty ordered', 'ordered qty', 'quantity ordered', 'qty', 'quantity', 'order qty', 'kuantiti'], weak: ['qty', 'quantity', 'ordered', 'kuantiti'], bad: /received|invoiced|balance|price|amount/ },
    { key: 'price', label: 'Unit price', required: false, type: 'number', strong: ['unit price', 'price', 'unit cost', 'rate', 'harga', 'price per unit'], weak: ['price', 'rate', 'harga', 'unit cost'], bad: /total|amount|tax|line/ },
    { key: 'amount', label: 'Amount (RM)', required: false, type: 'number', strong: ['amount', 'po amount', 'total', 'total amount', 'po total', 'line amount', 'line total', 'net amount', 'amount rm', 'jumlah', 'value'], weak: ['amount', 'total', 'jumlah'], bad: /tax|gst|sst|balance|paid|unit|price|rate|qty|quantity|discount|due/ },
    Object.assign({ key: 'unit', label: 'Unit (kg, box...)', required: false, type: 'text' }, UNIT),
  ];
  const RECEIPT_FIELDS = [
    Object.assign({ key: 'po', label: 'PO number', required: true, type: 'any' }, PO_REF),
    { key: 'doc', label: 'Delivery or GRN number', required: false, type: 'any', strong: ['grn no', 'grn', 'grn number', 'do no', 'do number', 'delivery order', 'delivery order no', 'delivery no', 'goods received no', 'receipt no', 'dn no'], weak: ['grn', 'delivery', 'do'], bad: /date|qty|quantity|status|amount/ },
    Object.assign({ key: 'supplier', label: 'Supplier', required: false, type: 'text' }, SUPPLIER),
    Object.assign({ key: 'date', label: 'Date received', required: false, type: 'date' }, DATE(['received date', 'date received', 'grn date', 'delivery date', 'date', 'tarikh', 'do date'], /due|paid|payment|created|posted|approved|expected/)),
    Object.assign({ key: 'item', label: 'Item or description', required: false, type: 'text' }, ITEM),
    { key: 'qty', label: 'Quantity received', required: false, type: 'number', strong: ['qty received', 'received qty', 'quantity received', 'received', 'grn qty', 'delivered qty', 'qty delivered', 'delivered', 'qty', 'quantity'], weak: ['received', 'delivered', 'qty', 'quantity'], bad: /ordered|invoiced|balance|price|amount/ },
    Object.assign({ key: 'unit', label: 'Unit (kg, box...)', required: false, type: 'text' }, UNIT),
  ];
  const FIELDS = { invoices: INVOICE_FIELDS, pos: PO_FIELDS, receipts: RECEIPT_FIELDS };

  /* which kind of export a file is: by its name and its headings (used when several files are dropped at once) */
  function classify(name, headers) {
    const n = String(name || '').toLowerCase();
    const hs = (headers || []).map((x) => String(x).toLowerCase()).join(' | ');
    const score = { invoices: 0, pos: 0, receipts: 0 };
    if (/invoice|\binv\b|\bap\b|bill|invois/.test(n)) score.invoices += 3;
    if (/\bpo\b|purchase|order|\bpo[-_ ]/.test(n)) score.pos += 3;
    if (/grn|goods|receiv|deliver|\bdo\b/.test(n)) score.receipts += 3;
    if (/invoice (no|number)|inv no|bill no|invoice date/.test(hs)) score.invoices += 2;
    if (/qty ordered|order qty|ordered qty|po date|order date/.test(hs)) score.pos += 2;
    if (/qty received|received qty|grn|delivered|date received|delivery order/.test(hs)) score.receipts += 2;
    const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
    return best[1] > 0 ? best[0] : 'invoices';
  }

  /* ---------- keys ---------- */
  const LEGAL = /\b(sdn|bhd|berhad|plt|pte|ltd|llp|inc|co|corp|enterprise|enterprises|trading)\b/g;
  const supplierKey = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(LEGAL, ' ').replace(/\s+/g, ' ').trim();
  const invKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const poKey = (s) => { const k = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); return /^po\d/.test(k) ? k.slice(2) : k; };
  const itemKey = (s, unit) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + (unit ? '|' + String(unit).toLowerCase().replace(/[^a-z0-9]+/g, '') : '');
  const sameSupplier = (a, b) => !!a && !!b && (a === b || (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))));
  const words = (k) => new Set(k.split('|')[0].split(' ').filter((w) => w.length > 1));
  // how alike two item names are: shared words over all words, or (when one name is wholly inside the other, "Eggs" and "Eggs grade B tray") a fixed 0.85
  function jaccard(a, b) {
    const A = words(a), Bw = words(b);
    if (!A.size || !Bw.size) return 0;
    let n = 0; A.forEach((w) => { if (Bw.has(w)) n++; });
    return Math.max(n / (A.size + Bw.size - n), n === Math.min(A.size, Bw.size) ? 0.85 : 0);
  }

  /* ---------- rows -> records ---------- */
  const colOf = (map, k) => (map && Number.isInteger(map[k]) && map[k] >= 0 ? map[k] : -1);
  const isTotal = (s) => /^(grand\s+|sub\s*)?total\b|^jumlah\b/i.test(s);

  function readTable(data, map, kind) {
    const get = (cells, k) => { const i = colOf(map, k); return i < 0 ? '' : cells[i]; };
    const order = T.detectOrder(data.rows.map((r) => get(r.cells, 'date')));
    const out = [], skipped = { noSupplier: 0, noInvoice: 0, noPo: 0, noAmount: 0, credit: 0, noDate: 0, totals: 0 };
    data.rows.forEach((r) => {
      const c = r.cells;
      const supplier = text(get(c, 'supplier')), item = text(get(c, 'item')), unit = text(get(c, 'unit'));
      const ref = kind === 'invoices' ? text(get(c, 'invoice')) : text(get(c, 'po'));
      if (isTotal(supplier) || isTotal(ref) || isTotal(item)) { skipped.totals++; return; }
      const qty = T.parseAmount(get(c, 'qty')), price = T.parseAmount(get(c, 'price'));
      let amount = T.parseAmount(get(c, 'amount'));
      if (!(amount > 0) && !(amount < 0) && qty > 0 && price > 0) amount = r2(qty * price);
      const date = T.parseDate(get(c, 'date'), order);
      const rec = { row: r.no, supplier, sKey: supplierKey(supplier), item, unit, iiKey: item ? itemKey(item, unit) : '', qty: qty > 0 ? qty : 0, date,
        price: price > 0 ? price : (qty > 0 && amount > 0 ? r2(amount / qty) : 0), amount: amount > 0 ? r2(amount) : 0 };
      if (kind === 'invoices') {
        if (!supplier) { skipped.noSupplier++; return; }
        if (!ref) { skipped.noInvoice++; return; }
        if (amount < 0) { skipped.credit++; return; }
        if (!(amount > 0)) { skipped.noAmount++; return; }
        if (!date) { skipped.noDate++; return; }
        const po = text(get(c, 'po'));
        Object.assign(rec, { inv: ref, iKey: invKey(ref), po, pKey: poKey(po), einv: text(get(c, 'einv')), doc: `${rec.sKey}|${invKey(ref)}` });
      } else {
        if (!ref) { skipped.noPo++; return; }
        if (kind === 'pos' && !(amount > 0) && !(qty > 0)) { skipped.noAmount++; return; }
        Object.assign(rec, { po: ref, pKey: poKey(ref), docNo: text(get(c, 'doc')) });
        if (kind === 'pos' && !(rec.amount > 0) && qty > 0 && rec.price > 0) rec.amount = r2(qty * rec.price);
      }
      out.push(rec);
    });
    return { rows: out, skipped, total: data.rows.length };
  }
  const readInvoices = (data, map) => readTable(data, map, 'invoices');
  const readPos = (data, map) => readTable(data, map, 'pos');
  const readReceipts = (data, map) => readTable(data, map, 'receipts');

  /* ---------- the checks ---------- */
  function analyse(invoices, pos, receipts, opts) {
    const o = opts || {};
    const haveItems = !!o.invoiceItems, havePoCol = !!o.invoicePo, haveEinv = !!o.invoiceEinv;
    const flags = [];
    const seen = new Set();
    const add = (f) => { const key = `${f.check}|${f.doc}|${f.row}|${f.extra || ''}`; if (seen.has(key)) return; seen.add(key); flags.push(Object.assign({ key, level: 'medium', related: [] }, f, { title: CHECK[f.check], amount: r2(f.amount || 0) })); };

    // the invoices as documents: one invoice number from one supplier
    const docs = new Map();
    invoices.forEach((l) => {
      if (!docs.has(l.doc)) docs.set(l.doc, { id: l.doc, supplier: l.supplier, sKey: l.sKey, inv: l.inv, iKey: l.iKey, date: l.date, lines: [], total: 0, einv: '' });
      const d = docs.get(l.doc); d.lines.push(l); d.total += l.amount; if (l.date < d.date) d.date = l.date; if (l.einv) d.einv = l.einv;
    });
    docs.forEach((d) => { d.total = r2(d.total); d.row = d.lines[0].row; });
    const docList = Array.from(docs.values());
    const base = (d, l) => ({ doc: d.id, supplier: d.supplier, invoice: d.inv, date: d.date, po: (l && l.po) || '', row: (l || d.lines[0]).row, file: 'invoices' });

    // 1. the same invoice twice
    docList.forEach((d) => {
      if (haveItems) {
        const first = new Map();
        d.lines.forEach((l) => {
          const k = `${l.iiKey}|${l.qty}|${l.amount}`;
          if (!first.has(k)) { first.set(k, l); return; }
          const a = first.get(k);
          add(Object.assign(base(d, l), { check: 'duplicate-invoice', level: 'high', amount: l.amount, extra: k,
            reason: `Invoice ${d.inv} from ${d.supplier} lists "${l.item}" (${money(l.amount)}) on rows ${a.row} and ${l.row}. The same line may have been entered twice.`, related: [{ row: a.row, file: 'invoices' }] }));
        });
      } else if (d.lines.length > 1) {
        const [a, ...rest] = d.lines;
        rest.forEach((l) => {
          const same = d.lines.slice(0, d.lines.indexOf(l)).some((x) => Math.abs(x.amount - l.amount) < 0.005);
          add(Object.assign(base(d, l), { check: 'duplicate-invoice', level: 'high', amount: l.amount,
            reason: same ? `Invoice ${d.inv} from ${d.supplier} is in the file twice, on rows ${a.row} and ${l.row}, both ${money(l.amount)}.`
              : `Invoice number ${d.inv} from ${d.supplier} is on rows ${a.row} (${money(a.amount)}) and ${l.row} (${money(l.amount)}) with different amounts.`, related: [{ row: a.row, file: 'invoices' }] }));
        });
      }
    });

    // 2. the same supplier, amount and (nearly) the same day under a different invoice number
    const byAmount = new Map();
    docList.filter((d) => d.total >= 50).forEach((d) => { const k = `${d.sKey}|${d.total.toFixed(2)}`; if (!byAmount.has(k)) byAmount.set(k, []); byAmount.get(k).push(d); });
    byAmount.forEach((g) => {
      if (g.length < 2) return;
      g.sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
      for (let j = 1; j < g.length; j++) {
        const early = g.slice(0, j).filter((e) => Math.abs(dayNo(g[j].date) - dayNo(e.date)) <= 3).pop();
        if (!early) continue;
        const same = early.date === g[j].date;
        const pk = (d) => Array.from(new Set(d.lines.map((l) => l.pKey).filter(Boolean))).sort().join(',');
        const samePo = !!pk(g[j]) && pk(g[j]) === pk(early);              // the same PO as well: very likely one invoice sent twice
        add(Object.assign(base(g[j]), { check: 'lookalike-invoice', level: samePo ? 'high' : same ? 'medium' : 'low', amount: g[j].total,
          reason: `${money(g[j].total)} from ${g[j].supplier}, ${same ? 'the same day' : `${Math.abs(dayNo(g[j].date) - dayNo(early.date))} days after`} as invoice ${early.inv} (row ${early.row})${samePo ? ', against the same PO' : ''}. Under a different number, so it may be the same invoice sent again.`, related: [{ row: early.row, file: 'invoices' }] }));
      }
    });

    // a line that is a copy of another is already one finding: it is left out of the running totals below, so it does not also make the original look over-billed
    const dupLine = new Set(flags.filter((f) => f.check === 'duplicate-invoice').map((f) => `${f.doc}|${f.row}`));

    // purchase orders as documents
    const poMap = new Map();
    (pos || []).forEach((l) => {
      if (!poMap.has(l.pKey)) poMap.set(l.pKey, { po: l.po, pKey: l.pKey, supplier: l.supplier, sKey: l.sKey, date: l.date, lines: [], total: 0, items: new Map(), row: l.row });
      const p = poMap.get(l.pKey); p.lines.push(l); p.total += l.amount; if (l.date && (!p.date || l.date < p.date)) p.date = l.date; if (!p.supplier && l.supplier) { p.supplier = l.supplier; p.sKey = l.sKey; }
      if (l.iiKey) { const it = p.items.get(l.iiKey) || { name: l.item, qty: 0, amount: 0, price: l.price, row: l.row }; it.qty += l.qty; it.amount += l.amount; if (l.price) it.price = l.price; p.items.set(l.iiKey, it); }
    });
    poMap.forEach((p) => { p.total = r2(p.total); });
    const havePos = poMap.size > 0;
    const canon = (p, key) => {                                  // an item as the PO names it: exactly, or by its words when one PO item is clearly the closest
      if (!p || !p.items.size || !key) return null;
      if (p.items.has(key)) return key;
      const ranked = Array.from(p.items.keys()).map((k) => [k, jaccard(key, k)]).sort((a, b) => b[1] - a[1]);
      return ranked[0][1] >= 0.6 && (!ranked[1] || ranked[0][1] > ranked[1][1]) ? ranked[0][0] : null;
    };

    // 3. no PO, or a PO that is not in the list; the PO issued to somebody else
    if (havePoCol || havePos) {
      docList.forEach((d) => {
        const blank = d.lines.filter((l) => !l.pKey), sum = (ls) => r2(ls.reduce((a, l) => a + l.amount, 0));
        if (blank.length) {
          const amt = sum(blank);
          add(Object.assign(base(d, blank[0]), { check: 'no-po', level: amt >= 1000 ? 'medium' : 'low', amount: amt, po: '',
            reason: `${money(amt)} from ${d.supplier} (invoice ${d.inv}) has no purchase order number${blank.length < d.lines.length ? ` on ${blank.length} of its ${d.lines.length} rows` : ''}. Spend with no PO was not approved before it was bought.` }));
        }
        if (!havePos) return;
        const byPo = new Map();
        d.lines.filter((l) => l.pKey).forEach((l) => { if (!byPo.has(l.pKey)) byPo.set(l.pKey, []); byPo.get(l.pKey).push(l); });
        byPo.forEach((ls, k) => {
          const p = poMap.get(k);
          if (!p) { add(Object.assign(base(d, ls[0]), { check: 'po-not-found', level: 'medium', amount: sum(ls), po: ls[0].po, extra: k, reason: `Invoice ${d.inv} from ${d.supplier} cites PO ${ls[0].po}, which is not in your purchase order list.` })); return; }
          if (p.sKey && d.sKey && !sameSupplier(p.sKey, d.sKey)) add(Object.assign(base(d, ls[0]), { check: 'supplier-mismatch', level: 'medium', amount: sum(ls), po: ls[0].po, extra: k, reason: `Invoice ${d.inv} is from ${d.supplier}, but PO ${p.po} was issued to ${p.supplier}.` }));
          if (p.date && d.date < p.date) add(Object.assign(base(d, ls[0]), { check: 'invoice-before-po', level: 'low', amount: sum(ls), po: ls[0].po, extra: k, reason: `Invoice ${d.inv} is dated ${niceDate(d.date)}, but PO ${p.po} was only raised on ${niceDate(p.date)}. The order may have been raised after the purchase.` }));
        });
      });
    }

    // 4. invoiced over the PO (running total, in invoice order)
    if (havePos) {
      const per = new Map();
      docList.forEach((d) => d.lines.filter((l) => l.pKey && poMap.has(l.pKey) && !dupLine.has(`${d.id}|${l.row}`)).forEach((l) => { if (!per.has(l.pKey)) per.set(l.pKey, []); per.get(l.pKey).push({ d, l }); }));
      per.forEach((list, k) => {
        const p = poMap.get(k);
        if (!(p.total > 0)) return;
        const tol = Math.max(1, p.total * 0.01);
        list.sort((a, b) => a.d.date.localeCompare(b.d.date) || a.l.row - b.l.row);
        let run = 0; const hit = new Map();
        list.forEach(({ d, l }) => {
          const before = run; run = r2(run + l.amount);
          if (run <= p.total + tol) return;
          const over = r2(Math.min(l.amount, run - p.total));
          const h = hit.get(d.id) || { d, l, over: 0, run: 0 }; h.over = r2(h.over + over); h.run = run; hit.set(d.id, h);
        });
        hit.forEach(({ d, l, over, run: r }) => add(Object.assign(base(d, l), { check: 'over-po', level: over >= 1000 || over >= p.total * 0.1 ? 'high' : 'medium', amount: over, po: p.po, extra: k,
          reason: `PO ${p.po} was for ${money(p.total)}, and ${money(r)} has been invoiced against it by this invoice. That is ${money(over)} over.` })));
      });
    }

    // 5. item by item: on the PO, at the PO's price, delivered
    if (havePos && haveItems) {
      const recFor = new Map(), recPos = new Set();
      (receipts || []).forEach((r) => { recPos.add(r.pKey); const p = poMap.get(r.pKey); const ck = canon(p, r.iiKey) || r.iiKey; if (!ck) return; const k = `${r.pKey}|${ck}`; recFor.set(k, (recFor.get(k) || 0) + r.qty); });
      const haveRecItems = (receipts || []).some((r) => r.iiKey);
      const running = new Map();
      const lines = [];
      docList.forEach((d) => d.lines.forEach((l) => { if (!dupLine.has(`${d.id}|${l.row}`)) lines.push({ d, l }); }));
      lines.sort((a, b) => a.d.date.localeCompare(b.d.date) || a.l.row - b.l.row);
      lines.forEach(({ d, l }) => {
        const p = poMap.get(l.pKey);
        if (!p || !p.items.size || !l.iiKey) return;
        const ck = canon(p, l.iiKey);
        if (!ck) { add(Object.assign(base(d, l), { check: 'item-not-on-po', level: 'medium', amount: l.amount, extra: l.iiKey, reason: `"${l.item}" (${money(l.amount)}) is on invoice ${d.inv}, but PO ${p.po} does not list that item.` })); return; }
        const it = p.items.get(ck);
        if (it.price > 0 && l.price > it.price * 1.01 && l.price - it.price >= 0.05) {
          const pct = (l.price / it.price - 1) * 100, extra = r2((l.price - it.price) * (l.qty || 1));
          add(Object.assign(base(d, l), { check: 'price-variance', level: extra >= 500 || pct >= 10 ? 'high' : 'medium', amount: extra, extra: ck,
            reason: `"${l.item}" is invoiced at ${money(l.price)}${l.unit ? ' per ' + l.unit : ''}, but PO ${p.po} says ${money(it.price)} (${pct.toFixed(pct >= 10 ? 0 : 1)}% more). On ${l.qty || 1} that is ${money(extra)} extra.` }));
        }
        if (l.qty > 0) {
          const k = `${l.pKey}|${ck}`, ran = r2((running.get(k) || 0) + l.qty); running.set(k, ran);
          if ((receipts || []).length && haveRecItems) {
            const got = recFor.get(k) || 0;
            if (recPos.has(l.pKey) && ran > got * 1.005 + 1e-9) {
              const excess = r2(Math.min(l.qty, ran - got)), each = l.price || it.price || 0;
              add(Object.assign(base(d, l), { check: 'billed-not-received', level: 'high', amount: r2(excess * each), extra: ck,
                reason: `${ran} ${l.unit || ''} of "${l.item}" billed on PO ${p.po} so far, but only ${got} ${l.unit || ''} received. ${excess} ${l.unit || ''} (${money(excess * each)}) is not on any delivery.`.replace(/\s+/g, ' ') }));
            }
          } else if (it.qty > 0 && ran > it.qty * 1.005 + 1e-9) {
            const excess = r2(Math.min(l.qty, ran - it.qty)), each = l.price || it.price || 0;
            add(Object.assign(base(d, l), { check: 'qty-over-ordered', level: 'medium', amount: r2(excess * each), extra: ck,
              reason: `${ran} ${l.unit || ''} of "${l.item}" billed on PO ${p.po} so far, but only ${it.qty} ${l.unit || ''} was ordered.`.replace(/\s+/g, ' ') }));
          }
        }
      });
    }
    // nothing received at all for a PO that has been invoiced
    if (havePos && (receipts || []).length) {
      const recPos = new Set(receipts.map((r) => r.pKey));
      docList.forEach((d) => {
        const ls = d.lines.filter((l) => l.pKey && poMap.has(l.pKey) && !recPos.has(l.pKey));
        const byPo = new Map(); ls.forEach((l) => { if (!byPo.has(l.pKey)) byPo.set(l.pKey, []); byPo.get(l.pKey).push(l); });
        byPo.forEach((x, k) => add(Object.assign(base(d, x[0]), { check: 'no-delivery', level: 'medium', amount: r2(x.reduce((a, l) => a + l.amount, 0)), po: x[0].po, extra: k,
          reason: `Invoice ${d.inv} (${money(x.reduce((a, l) => a + l.amount, 0))}) is against PO ${x[0].po}, but no delivery or goods-received record is in your list for it.` })));
      });
    }

    // 6. e-invoice reference
    if (haveEinv) docList.forEach((d) => { if (!d.einv) add(Object.assign(base(d), { check: 'no-einvoice', level: 'low', amount: d.total, reason: `Invoice ${d.inv} from ${d.supplier} has no e-invoice reference.` })); });

    // one cause, one finding: an invoice sent twice also looks like "over the PO" and "billed, not received"; a price above the PO also makes the invoice go over it
    const copy = new Set(flags.filter((f) => f.check === 'duplicate-invoice' || (f.check === 'lookalike-invoice' && f.level === 'high')).map((f) => f.doc));
    const cause = new Set(flags.filter((f) => f.check === 'price-variance' || f.check === 'item-not-on-po' || f.check === 'billed-not-received' || f.check === 'qty-over-ordered').map((f) => f.doc));
    for (let i = flags.length - 1; i >= 0; i--) {
      const f = flags[i];
      if ((copy.has(f.doc) && ['over-po', 'billed-not-received', 'qty-over-ordered', 'no-delivery'].includes(f.check)) || (cause.has(f.doc) && f.check === 'over-po')) flags.splice(i, 1);
    }
    flags.sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || b.amount - a.amount || a.supplier.localeCompare(b.supplier) || a.row - b.row);
    const counts = { high: 0, medium: 0, low: 0 };
    flags.forEach((f) => { counts[f.level]++; });

    // the money at stake: per invoice, the most that a high or medium finding says, never more than the invoice
    const per = new Map();
    flags.filter((f) => f.level !== 'low').forEach((f) => {
      const e = per.get(f.doc) || { lines: new Map(), docs: 0 };
      const dl = f.check === 'no-po' || f.check === 'po-not-found' || f.check === 'supplier-mismatch' || f.check === 'over-po' || f.check === 'no-delivery' || f.check === 'lookalike-invoice';
      if (dl) e.docs = Math.max(e.docs, f.amount); else e.lines.set(f.row, Math.max(e.lines.get(f.row) || 0, f.amount));
      per.set(f.doc, e);
    });
    let atRisk = 0;
    per.forEach((e, id) => { const lineSum = Array.from(e.lines.values()).reduce((a, n) => a + n, 0); atRisk += Math.min(docs.get(id).total, Math.max(e.docs, lineSum)); });

    // where to pay less: the same item dearer from one supplier, and prices that crept up
    const priced = invoices.filter((l) => l.iiKey && l.qty > 0 && l.price > 0);
    const cheaper = [], creep = [];
    const byItem = new Map();
    priced.forEach((l) => { if (!byItem.has(l.iiKey)) byItem.set(l.iiKey, []); byItem.get(l.iiKey).push(l); });
    byItem.forEach((ls, k) => {
      const bySup = new Map();
      ls.forEach((l) => { const e = bySup.get(l.sKey) || { supplier: l.supplier, qty: 0, amount: 0, rows: [] }; e.qty += l.qty; e.amount += l.amount; e.rows.push(l.row); bySup.set(l.sKey, e); });
      if (bySup.size >= 2) {
        const sups = Array.from(bySup.values()).map((e) => Object.assign(e, { avg: e.amount / e.qty }));
        const best = sups.reduce((a, b) => (b.avg < a.avg ? b : a));
        const dearer = sups.filter((e) => e !== best && e.avg >= best.avg * 1.05).map((e) => ({ supplier: e.supplier, price: r2(e.avg), qty: r2(e.qty), saving: r2((e.avg - best.avg) * e.qty) }));
        const saving = r2(dearer.reduce((a, e) => a + e.saving, 0));
        if (saving >= 20) cheaper.push({ item: ls[0].item, unit: ls[0].unit, best: { supplier: best.supplier, price: r2(best.avg) }, others: dearer, saving });
      }
      // price creep, per supplier: three or more purchases and the latest 10% above the first
      bySup.forEach((e, sk) => {
        const mine = ls.filter((l) => l.sKey === sk).sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row);
        if (mine.length < 3) return;
        const first = mine[0], last = mine[mine.length - 1];
        if (last.price < first.price * 1.1 || last.price - first.price < 0.1) return;
        const extra = r2(mine.slice(1).reduce((a, l) => a + Math.max(0, l.price - first.price) * l.qty, 0));
        creep.push({ supplier: first.supplier, item: first.item, unit: first.unit, from: r2(first.price), to: r2(last.price), pct: Math.round((last.price / first.price - 1) * 100), since: first.date, until: last.date, extra });
      });
    });
    cheaper.sort((a, b) => b.saving - a.saving); creep.sort((a, b) => b.extra - a.extra);

    // spend and suppliers
    const bySupplier = new Map();
    docList.forEach((d) => { const e = bySupplier.get(d.sKey) || { name: d.supplier, invoices: 0, total: 0, high: 0, medium: 0, low: 0 }; e.invoices++; e.total += d.total; bySupplier.set(d.sKey, e); });
    flags.forEach((f) => { const e = bySupplier.get(supplierKey(f.supplier)); if (e) e[f.level]++; });
    const total = r2(docList.reduce((a, d) => a + d.total, 0));
    const suppliers = Array.from(bySupplier.values()).map((e) => Object.assign(e, { total: r2(e.total), share: total ? e.total / total : 0 })).sort((a, b) => b.total - a.total);
    const dates = docList.map((d) => d.date).sort();
    const flaggedInvoices = new Set(flags.filter((f) => f.level !== 'low').map((f) => f.doc)).size;

    const notes = [];
    if (!havePos) notes.push('No purchase orders were added, so Flow checks duplicates and prices only. Add your PO list to check what was ordered.');
    else if (!(receipts || []).length) notes.push('No goods-received list was added, so Flow cannot tell whether what was billed was delivered.');
    if (!haveItems) notes.push('There is no item column in the invoices, so price and quantity checks are off.');
    if (havePos && !(pos || []).some((p) => p.iiKey) && haveItems) notes.push('The PO list has no item column, so the checks compare totals only.');
    if (havePos) notes.push('Amounts are compared as they are in each file. If one has tax in it and the other does not, pick the matching amount column.');

    return { flags, counts, atRisk: r2(atRisk), flaggedInvoices, savings: { cheaper, creep, cheaperTotal: r2(cheaper.reduce((a, c) => a + c.saving, 0)), creepTotal: r2(creep.reduce((a, c) => a + c.extra, 0)) },
      suppliers, notes, docs: docList.length, totals: { lines: invoices.length, invoices: docList.length, suppliers: suppliers.length, total, pos: poMap.size, receipts: (receipts || []).length, first: dates[0] || '', last: dates[dates.length - 1] || '' } };
  }

  /* ---------- spreadsheets to hand over ---------- */
  function csvRows(rep) {
    const out = [['Level', 'Check', 'Supplier', 'Invoice no.', 'Invoice date', 'PO no.', 'Row in your invoice file', 'Amount at stake (RM)', 'What was found']];
    rep.flags.forEach((f) => out.push([f.level[0].toUpperCase() + f.level.slice(1), f.title, f.supplier, f.invoice, f.date, f.po, f.row, f.amount.toFixed(2), f.reason]));
    out.push([]);
    out.push(['Invoices checked', rep.totals.invoices, '', '', '', '', '', rep.totals.total.toFixed(2)]);
    out.push(['At stake on high and medium findings', '', '', '', '', '', '', rep.atRisk.toFixed(2)]);
    return out;
  }
  function savingsRows(rep) {
    const out = [['Kind', 'Item', 'Supplier', 'Price from (RM)', 'Price to or cheapest (RM)', 'Change or cheapest supplier', 'Extra cost or saving (RM)']];
    rep.savings.cheaper.forEach((c) => c.others.forEach((e) => out.push(['Cheaper elsewhere', c.item + (c.unit ? ` (${c.unit})` : ''), e.supplier, e.price.toFixed(2), c.best.price.toFixed(2), c.best.supplier, e.saving.toFixed(2)])));
    rep.savings.creep.forEach((c) => out.push(['Price crept up', c.item + (c.unit ? ` (${c.unit})` : ''), c.supplier, c.from.toFixed(2), c.to.toFixed(2), `+${c.pct}%`, c.extra.toFixed(2)]));
    return out;
  }

  /* ---------- a made-up set, with a few things wrong on purpose ---------- */
  function sample(now) {
    const today = now || new Date();
    const md = (back) => { const d = new Date(today.getFullYear(), today.getMonth() - back, 1); return { y: d.getFullYear(), m: d.getMonth() + 1 }; };
    const months = [md(3), md(2), md(1)];
    const dd = (y, m, d) => `${pad(d)}/${pad(m)}/${y}`;
    const SUP = { fresh: 'Kajang Fresh Poultry Sdn Bhd', grain: 'Seri Padi Trading', oil: 'Minyak Emas Enterprise', egg: 'Telur Segar Supplies', linen: 'Bangi Linen Services', amen: 'Hotel Amenities Malaysia Sdn Bhd', clean: 'CleanPro Chemicals', pest: 'SafeGuard Pest Control', grain2: 'Mega Rice Wholesale', eng: 'Teknik Servis Sdn Bhd' };
    const po = [], inv = [], rec = [];
    let poSeq = 3000, invSeq = 20000, grnSeq = 5000;
    // [supplier, item, uom, qty, price]: ordered each month
    const monthly = [
      [SUP.fresh, 'Chicken whole (broiler)', 'kg', 220, [8.9, 9.6, 10.4]], [SUP.grain, 'Rice 10kg bag (Jasmine)', 'bag', 60, [38.5, 38.5, 38.5]], [SUP.grain2, 'Rice 10kg bag (Jasmine)', 'bag', 40, [34, 34, 34]],
      [SUP.oil, 'Cooking oil 17kg tin', 'tin', 24, [112, 112, 112]], [SUP.egg, 'Eggs grade B tray of 30', 'tray', 200, [11.2, 11.2, 11.4]], [SUP.linen, 'Linen laundry service', 'month', 1, [4850, 4850, 4850]],
      [SUP.amen, 'Shampoo 30ml (carton 500)', 'carton', 12, [265, 265, 265]], [SUP.clean, 'Floor cleaner 20L', 'drum', 18, [96, 96, 96]], [SUP.eng, 'Aircond filter replacement', 'job', 6, [185, 185, 185]],
    ];
    months.forEach((mo, mi) => monthly.forEach(([sup, item, uom, qty, prices], k) => {
      const price = prices[mi], day = 2 + ((k * 3 + mi) % 8);
      const poNo = `PO-${++poSeq}`, amount = r2(qty * price);
      po.push({ no: poNo, date: dd(mo.y, mo.m, day), sup, item, uom, qty, price, amount });
      rec.push({ grn: `GRN-${++grnSeq}`, date: dd(mo.y, mo.m, day + 2), po: poNo, sup, item, qty });
      inv.push({ sup, no: `INV-${++invSeq}`, date: dd(mo.y, mo.m, day + 5), po: poNo, item, uom, qty, price, amount });
    }));
    const last = months[2], mid = months[1], m1 = months[0];
    const find = (sup, mo) => inv.filter((x) => x.sup === sup && x.date.slice(3, 5) === pad(mo.m))[0];
    const poOf = (x) => po.find((p) => p.no === x.po);
    // 1. the same invoice entered twice
    const dupSrc = find(SUP.fresh, last); inv.push(Object.assign({}, dupSrc));
    // 2. the same amount re-sent under a new number two days later
    const lin = find(SUP.linen, mid); inv.push(Object.assign({}, lin, { no: lin.no + 'A', date: dd(mid.y, mid.m, +lin.date.slice(0, 2) + 2) }));
    // 3. oil invoiced above the PO price
    const oil = find(SUP.oil, last); oil.price = 128; oil.amount = r2(oil.qty * oil.price);
    // 4. eggs billed for 200 trays, 180 received
    const egg = find(SUP.egg, mid); rec.find((r) => r.po === egg.po).qty = 180;
    // 5. amenities invoiced with no delivery on record, and a PO that is not in the list
    const am = find(SUP.amen, last); rec.splice(rec.findIndex((r) => r.po === am.po), 1);
    const ghost = find(SUP.clean, last); ghost.po = 'PO-9999';
    // 6. an engineering job over the PO: two invoices against one PO
    const eng = find(SUP.eng, mid); inv.push({ sup: SUP.eng, no: `INV-${++invSeq}`, date: dd(mid.y, mid.m, +eng.date.slice(0, 2) + 6), po: eng.po, item: 'Aircond filter replacement', uom: 'job', qty: 2, price: 185, amount: 370 });
    // 7. spend with no PO at all
    inv.push({ sup: SUP.pest, no: 'SG-2209', date: dd(last.y, last.m, 14), po: '', item: 'Quarterly pest control', uom: 'job', qty: 1, price: 3250, amount: 3250 });
    // 8. an invoice dated before its PO
    const early = find(SUP.grain, mid); const earlyPo = poOf(early); early.date = dd(mid.y, mid.m, +earlyPo.date.slice(0, 2) - 1);
    void m1;
    const sort = (a, b) => a.date.slice(6).localeCompare(b.date.slice(6)) || a.date.slice(3, 5).localeCompare(b.date.slice(3, 5)) || a.date.slice(0, 2).localeCompare(b.date.slice(0, 2));
    inv.sort(sort); po.sort(sort); rec.sort(sort);
    const fmt = (n) => n.toFixed(2);
    const invoices = { name: 'Sample supplier invoices (made up).xlsx', headers: ['Supplier', 'Invoice No', 'Invoice Date', 'PO No', 'Item Description', 'UOM', 'Qty', 'Unit Price (RM)', 'Amount (RM)', 'e-Invoice UUID', 'Status'], headerRow: 1,
      rows: inv.map((x, i) => ({ no: i + 2, cells: [x.sup, x.no, x.date, x.po, x.item, x.uom, x.qty, fmt(x.price), fmt(x.amount), i % 9 === 3 ? '' : `EI${String(7000000 + i * 37)}`, i % 4 ? 'Paid' : 'Approved'] })) };
    const pos = { name: 'Sample purchase orders (made up).xlsx', headers: ['PO No', 'PO Date', 'Supplier', 'Item', 'UOM', 'Qty Ordered', 'Unit Price', 'Amount'], headerRow: 1,
      rows: po.map((x, i) => ({ no: i + 2, cells: [x.no, x.date, x.sup, x.item, x.uom, x.qty, fmt(x.price), fmt(x.amount)] })) };
    const receipts = { name: 'Sample goods received (made up).xlsx', headers: ['GRN No', 'Received Date', 'PO No', 'Supplier', 'Item', 'Qty Received'], headerRow: 1,
      rows: rec.map((x, i) => ({ no: i + 2, cells: [x.grn, x.date, x.po, x.sup, x.item, x.qty] })) };
    return { invoices, pos, receipts };
  }

  /* the whole run from three tables and their column maps */
  function run(src) {
    const inv = readInvoices(src.invoices.data, src.invoices.map);
    const pos = src.pos ? readPos(src.pos.data, src.pos.map) : { rows: [], skipped: {}, total: 0 };
    const rec = src.receipts ? readReceipts(src.receipts.data, src.receipts.map) : { rows: [], skipped: {}, total: 0 };
    const m = src.invoices.map;
    const report = analyse(inv.rows, pos.rows, rec.rows, { invoiceItems: m.item >= 0, invoicePo: m.po >= 0, invoiceEinv: m.einv >= 0 });
    return { report, inv, pos, rec };
  }

  const api = { FIELDS, CHECK, LEVELS, classify, readInvoices, readPos, readReceipts, analyse, run, sample, csvRows, savingsRows, supplierKey, invKey, poKey, itemKey, guess: (data, fields) => B.guess(data, fields) };
  root.Match = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
