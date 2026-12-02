/* Flow Audit, supplier invoices (match.html): pick the invoice export (and, if there is one, the purchase orders and goods received), check the columns,
   read the findings. The work is in js/match.js; this file only draws. Nothing here talks to a server. */
(function () {
  'use strict';
  const T = window.Tabular, M = window.Match;
  const $ = (s, r) => (r || document).querySelector(s);
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (v == null || v === false) return;
      if (k === 'text') e.textContent = v; else if (k === 'html') e.innerHTML = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    });
    kids.flat().forEach((c) => { if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return e;
  }
  const money = (n) => 'RM ' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money0 = (n) => 'RM ' + Math.round(Number(n) || 0).toLocaleString('en-US');
  const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many || one + 's'}`;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const niceDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? `${+iso.slice(8)} ${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '');
  const niceMonth = (iso) => (/^\d{4}-\d{2}/.test(iso || '') ? `${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}` : '');
  const ICON = {
    file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>',
  };
  const LEVEL = { high: 'High', medium: 'Medium', low: 'Low' };
  const KINDS = [
    { key: 'invoices', title: 'Supplier invoices', required: true, hint: 'The invoices you were billed. One row per invoice, or one per item.' },
    { key: 'pos', title: 'Purchase orders', required: false, hint: 'What you ordered. Lets Flow check price, quantity and approval.' },
    { key: 'receipts', title: 'Goods received', required: false, hint: 'Delivery orders or GRNs. Lets Flow check what was billed was delivered.' },
  ];
  const CHECK_HELP = {
    'duplicate-invoice': 'The same invoice, or the same line of one, entered more than once.',
    'lookalike-invoice': 'The same supplier, amount and (nearly) the same day under a different invoice number.',
    'no-po': 'An invoice with no purchase order number: it was not approved before it was bought.',
    'po-not-found': 'The invoice names a purchase order that is not in your PO list.',
    'supplier-mismatch': 'The invoice cites a PO that was issued to a different supplier.',
    'over-po': 'More has been invoiced against a PO than the PO was for.',
    'item-not-on-po': 'An invoiced item that the purchase order does not list.',
    'price-variance': 'An item invoiced at a higher unit price than the purchase order says.',
    'billed-not-received': 'More billed than the goods-received list says was delivered.',
    'no-delivery': 'The PO has been invoiced, but nothing is recorded as received for it.',
    'qty-over-ordered': 'More of an item billed than was ordered.',
    'invoice-before-po': 'The invoice is dated before its purchase order was raised.',
    'no-einvoice': 'No e-invoice reference on the invoice.',
  };

  const state = { invoices: null, pos: null, receipts: null, sample: false, level: 'all', rep: null, run: null, open: {}, shown: {}, allSuppliers: false };

  /* ---------- reading files ---------- */
  function message(text, kind) {
    const m = $('#msg'); m.textContent = '';
    if (text) m.append(h('div', { class: 'banner ' + (kind || 'warn') }, h('span', { text }), h('button', { class: 'link', type: 'button', text: 'Dismiss', onclick: () => message('') })));
  }
  const bigSheet = (sheets) => sheets.reduce((best, s, i) => (s.rows.length > sheets[best].rows.length ? i : best), 0);
  function source(name, sheets, idx, kind) {
    const data = T.toTable(sheets[idx].rows);
    if (!data.rows.length || !data.headers.length) throw new Error(`I found no rows of data in "${sheets[idx].name}". Is the table on another sheet?`);
    return { name, sheets, sheetIdx: idx, data, map: M.guess(data, M.FIELDS[kind]) };
  }
  async function readOne(file, kind) {
    const wb = await T.readFile(file, window.JSZip);
    const idx = bigSheet(wb.sheets);
    const k = kind || M.classify(wb.name, T.toTable(wb.sheets[idx].rows).headers);
    state[k] = source(wb.name, wb.sheets, idx, k);
    if (k === 'invoices') { state.sample = false; state.level = 'all'; state.shown = {}; }
    return k;
  }
  async function pick(files, kind) {
    try {
      message('');
      const list = Array.from(files || []).slice(0, 3);
      for (const f of list) await readOne(f, list.length === 1 ? kind : null);
      if (!state.invoices) { message('I did not find your invoice file. Please choose it under "Supplier invoices".'); }
      refresh();
    } catch (e) { message((e && e.message) || "I couldn't read that file."); }
  }
  function useSample() {
    const s = M.sample();
    KINDS.forEach((k) => { state[k.key] = { name: s[k.key].name, sheets: [{ name: 'Sheet1', rows: [] }], sheetIdx: 0, data: s[k.key], map: M.guess(s[k.key], M.FIELDS[k.key]) }; });
    state.sample = true; state.level = 'all'; state.shown = {};
    message(''); refresh();
  }
  function reset() { KINDS.forEach((k) => { state[k.key] = null; }); state.rep = state.run = null; state.sample = false; state.level = 'all'; state.shown = {}; message(''); refresh(); window.scrollTo({ top: 0 }); }

  /* ---------- checking ---------- */
  const missing = (k) => (state[k] ? M.FIELDS[k].filter((f) => f.required && state[k].map[f.key] < 0) : []);
  function compute() {
    state.rep = state.run = null;
    if (!state.invoices || missing('invoices').length) return;
    const src = { invoices: state.invoices };
    if (state.pos && !missing('pos').length) src.pos = state.pos;
    if (state.receipts && !missing('receipts').length) src.receipts = state.receipts;
    state.run = M.run(src);
    if (state.run.inv.rows.length) state.rep = state.run.report;
  }

  /* ---------- drawing ---------- */
  function refresh() {
    const loaded = !!state.invoices;
    $('#intro').hidden = loaded; $('#work').hidden = !loaded; $('#btnAgain').hidden = !loaded;
    if (!loaded) { $('#btnPrint').hidden = true; document.title = 'Flow Audit – supplier invoices'; drawSlots(); return; }
    compute();
    $('#btnPrint').hidden = !state.rep;
    document.title = `Flow Audit – ${state.invoices.name}`;
    drawBanner(); drawSources(); drawResults();
  }

  function drawSlots() {
    const el = $('#slots'); el.textContent = '';
    KINDS.forEach((k) => el.append(h('div', { class: 'slot' + (k.required ? ' req' : '') },
      h('b', {}, k.title, h('i', { text: k.required ? 'needed' : 'optional' })), h('span', { text: k.hint }),
      h('button', { class: 'ghost sm', type: 'button', text: 'Choose a file', onclick: () => { $('#file_' + k.key).click(); } }))));
  }

  function drawBanner() {
    const b = $('#sampleBanner'); b.textContent = '';
    if (state.sample) b.append(h('div', { class: 'banner' }, h('span', { html: '<b>Sample data.</b> Every supplier, invoice and item here is made up, with a few things wrong on purpose so you can see what Flow finds.' }), h('button', { class: 'link', type: 'button', text: 'Use my own files', onclick: () => $('#file_invoices').click() })));
  }

  function sheetPicker(kind) {
    const s = state[kind];
    if (s.sheets.length < 2) return null;
    return h('label', { class: 'sheetsel' }, h('span', { text: 'Sheet' }), h('select', { 'aria-label': 'Sheet', onchange: (e) => { try { state[kind] = source(s.name, s.sheets, +e.target.value, kind); refresh(); } catch (err) { message(err.message); e.target.value = s.sheetIdx; } } },
      s.sheets.map((sh, i) => h('option', { value: i, selected: i === s.sheetIdx }, `${sh.name} (${plural(Math.max(0, sh.rows.length - 1), 'row')})`))));
  }
  function mapRow(kind, f) {
    const src = state[kind], cur = src.map[f.key];
    const sel = h('select', { 'aria-label': f.label, class: f.required && cur < 0 ? 'need' : '', onchange: (e) => { src.map[f.key] = +e.target.value; refresh(); } },
      h('option', { value: -1, selected: cur < 0 }, f.required ? 'Choose a column…' : 'Not in my file'), src.data.headers.map((hd, i) => h('option', { value: i, selected: i === cur }, hd)));
    const samples = [];
    if (cur >= 0) for (let r = 0; r < src.data.rows.length && samples.length < 3; r++) { const v = src.data.rows[r].cells[cur]; if (!T.blank(v)) samples.push(String(v).length > 22 ? String(v).slice(0, 21) + '…' : String(v)); }
    return h('label', { class: 'mf' }, h('span', { class: 'ml' }, f.label, f.required ? h('i', { text: ' *' }) : null), sel, h('span', { class: 'ms', text: cur >= 0 ? `e.g. ${samples.join(' · ')}` : f.required ? 'Pick the column that holds this' : '' }));
  }
  function summaryText(kind) {
    const src = state[kind], run = state.run && state.run[kind === 'invoices' ? 'inv' : kind === 'pos' ? 'pos' : 'rec'];
    const need = missing(kind);
    if (need.length) return `Still needed: ${need.map((f) => f.label.toLowerCase()).join(', ')}`;
    const got = M.FIELDS[kind].filter((f) => src.map[f.key] >= 0);
    const first = got.slice(0, 3).map((f) => `${f.label} = ${src.data.headers[src.map[f.key]]}`).join(' · ');
    return (run ? `${plural(run.rows.length, 'row')} read of ${run.total.toLocaleString('en-US')} · ` : '') + first + (got.length > 3 ? ` · and ${got.length - 3} more` : '');
  }

  function drawSources() {
    const el = $('#sources'); el.textContent = '';
    KINDS.forEach((k, i) => {
      const src = state[k.key];
      if (!src) {
        el.append(h('section', { class: 'card leavecard' }, h('div', { class: 'leaveask' }, h('span', { class: 'sn', text: i + 1 }), h('div', { class: 'st' }, h('b', { text: k.title + ' (optional)' }), h('small', { text: k.hint })),
          h('button', { class: 'ghost sm', type: 'button', text: 'Choose a file', onclick: () => $('#file_' + k.key).click() }))));
        return;
      }
      const need = missing(k.key);
      const open = state.open[k.key] == null ? need.length > 0 : state.open[k.key];
      el.append(h('section', { class: 'card mapcard' }, h('details', { class: 'maps', open, ontoggle: (e) => { state.open[k.key] = e.target.open; } },
        h('summary', {}, h('span', { class: 'sn', text: i + 1 }), h('span', { class: 'st' }, h('b', { text: `${k.title}: ${src.name}` }), h('small', { text: summaryText(k.key) })),
          h('span', { class: 'chip ' + (need.length ? 'warn' : 'ok'), text: need.length ? 'Needs you' : 'Looks right' }), h('span', { class: 'chev', 'aria-hidden': 'true' })),
        h('div', { class: 'leaveacts' }, sheetPicker(k.key), h('button', { class: 'ghost sm', type: 'button', text: 'Change file', onclick: () => $('#file_' + k.key).click() }),
          k.required ? null : h('button', { class: 'ghost sm', type: 'button', text: 'Remove', onclick: () => { state[k.key] = null; refresh(); } })),
        h('div', { class: 'mgrid' }, M.FIELDS[k.key].map((f) => mapRow(k.key, f))))));
    });
  }

  function download(name, rows) {
    const url = URL.createObjectURL(new Blob([T.toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    const a = h('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const baseName = () => state.invoices.name.replace(/\.[^.]+$/, '').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'invoices';

  function skippedText(sk) {
    if (!sk) return '';
    const parts = [];
    if (sk.noSupplier) parts.push(`${plural(sk.noSupplier, 'row')} without a supplier`);
    if (sk.noInvoice) parts.push(`${plural(sk.noInvoice, 'row')} without an invoice number`);
    if (sk.noDate) parts.push(`${plural(sk.noDate, 'row')} without a readable date`);
    if (sk.noAmount) parts.push(`${plural(sk.noAmount, 'row')} without an amount`);
    if (sk.credit) parts.push(`${plural(sk.credit, 'credit note')}`);
    if (sk.totals) parts.push(`${plural(sk.totals, 'total row')}`);
    return parts.length ? `Left out of the invoice check: ${parts.join(', ')}.` : '';
  }

  function drawResults() {
    const el = $('#results'); el.textContent = '';
    const rep = state.rep;
    if (!rep) {
      const sk = state.run ? skippedText(state.run.inv.skipped) : '';
      el.append(h('section', { class: 'card empty' }, h('b', { text: missing('invoices').length ? 'Pick the invoice columns above and the findings will appear here.' : 'No invoice rows could be read with these columns.' }), sk ? h('p', { class: 'fine', text: sk }) : null));
      return;
    }
    const cnt = rep.counts, t = rep.totals;
    const period = t.first.slice(0, 7) === t.last.slice(0, 7) ? niceMonth(t.first) : `${niceMonth(t.first)} to ${niceMonth(t.last)}`;
    el.append(h('div', { class: 'printhead' }, h('b', { text: 'Flow Audit: supplier invoices' }), h('span', { text: `${state.invoices.name} · ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} · prepared with Flow by WFC Systems` })));
    el.append(h('section', { class: 'card headline' },
      h('div', { class: 'hl-main' }, h('span', { class: 'hl-k', text: 'The result' }),
        rep.flaggedInvoices
          ? h('h2', {}, `Flow found ${plural(rep.flaggedInvoices, 'invoice')} to query, `, h('span', { class: 'hl-amt', text: `${money0(rep.atRisk)} at stake` }))
          : h('h2', {}, cnt.low ? 'Nothing serious. A few small notes.' : 'Every invoice passed.'),
        h('p', { text: `${plural(t.invoices, 'invoice')} from ${plural(t.suppliers, 'supplier')} · ${period} · ${money0(t.total)} billed.${rep.savings.cheaperTotal + rep.savings.creepTotal > 0 ? ` Separately, about ${money0(rep.savings.cheaperTotal + rep.savings.creepTotal)} of price differences are worth a conversation (below).` : ''} “At stake” is what might be overpaid or unsupported. It is a list to query with suppliers, not a verdict.` })),
      h('div', { class: 'hl-tiles' }, ['high', 'medium', 'low'].map((lv) => h('button', { type: 'button', class: `hl-tile lvl-${lv}` + (state.level === lv ? ' on' : ''), 'aria-pressed': state.level === lv ? 'true' : 'false',
        onclick: () => { state.level = state.level === lv ? 'all' : lv; drawResults(); } }, h('b', { text: cnt[lv] }), h('span', { text: LEVEL[lv] }))))));

    const notes = rep.notes.slice();
    const sk = skippedText(state.run.inv.skipped); if (sk) notes.unshift(sk);
    if (state.run.pos.rows.length < state.run.pos.total && state.pos) notes.push(`${plural(state.run.pos.total - state.run.pos.rows.length, 'purchase order row')} could not be read.`);
    if (notes.length) el.append(h('ul', { class: 'notes' }, notes.map((n) => h('li', { text: n }))));

    el.append(findingsCard(rep));
    el.append(h('div', { class: 'cards2' }, [cheaperCard(rep), creepCard(rep), spendCard(rep), supplierCard(rep)].filter(Boolean)));
    el.append(h('section', { class: 'card about' }, h('b', { text: 'How to read this' }),
      h('p', { text: 'Every finding names the row in your invoice file, so you can find it in your own system. Flow changes nothing. All the checks run inside this page, with no AI and no upload, so the same files always give the same result.' }),
      h('p', { text: 'This is a one-off check on exports. WFC Systems can run the same checks on every invoice as it arrives, read invoices straight from PDFs and photos, and post the result to your accounting system.' })));
  }

  function findingsCard(rep) {
    const flags = rep.flags.filter((f) => state.level === 'all' || f.level === state.level);
    const card = h('section', { class: 'card findings' }, h('div', { class: 'fhead' },
      h('div', {}, h('h3', { text: 'What Flow found' }), h('small', { text: state.level === 'all' ? `${plural(rep.flags.length, 'finding')} on ${plural(new Set(rep.flags.map((f) => f.doc)).size, 'invoice')}` : `${plural(flags.length, LEVEL[state.level].toLowerCase() + ' finding')}. Click the number again to see all.` })),
      h('div', { class: 'fbtns' }, h('button', { class: 'ghost sm', type: 'button', onclick: () => download(`flow-invoices-${baseName()}.csv`, M.csvRows(rep)) }, h('span', { class: 'bico', html: ICON.down }), 'Findings (CSV)'))));
    if (!flags.length) { card.append(h('p', { class: 'nofind', text: rep.flags.length ? 'No findings at this level.' : 'Nothing found. Every invoice passed the checks.' })); return card; }
    const groups = new Map();
    flags.forEach((f) => { if (!groups.has(f.check)) groups.set(f.check, []); groups.get(f.check).push(f); });
    const rank = (l) => Math.min(...l.map((f) => M.LEVELS.indexOf(f.level)));
    const total = (l) => l.reduce((a, f) => a + f.amount, 0);
    const ordered = Array.from(groups.entries()).sort((a, b) => rank(a[1]) - rank(b[1]) || total(b[1]) - total(a[1]));
    ordered.forEach(([check, list], gi) => {
      const lv = M.LEVELS[rank(list)], sum = list.reduce((a, f) => a + f.amount, 0), cap = state.shown[check] || 12;
      card.append(h('details', { class: `fgroup lvl-${lv}`, open: gi === 0 || ordered.length <= 3 },
        h('summary', {}, h('span', { class: 'gdot' }), h('span', { class: 'gt' }, h('b', { text: M.CHECK[check] }), h('small', { text: CHECK_HELP[check] || '' })),
          h('span', { class: 'gn', text: plural(list.length, 'invoice') }), h('span', { class: 'ga', text: money0(sum) }), h('span', { class: 'chev', 'aria-hidden': 'true' })),
        h('div', { class: 'flist' }, list.slice(0, cap).map(flagRow),
          list.length > cap ? h('button', { class: 'link more', type: 'button', text: `Show ${Math.min(40, list.length - cap)} more of ${list.length - cap}`, onclick: () => { state.shown[check] = cap + 40; drawResults(); } }) : null)));
    });
    return card;
  }
  function flagRow(f) {
    const meta = [f.supplier, `invoice ${f.invoice}`, `row ${f.row}`, niceDate(f.date), f.po ? `PO ${f.po}` : ''].filter(Boolean);
    return h('div', { class: `frow lvl-${f.level}` }, h('div', { class: 'fl' }, h('span', { class: `lvlpill lvl-${f.level}`, text: LEVEL[f.level] })),
      h('div', { class: 'fm' }, h('div', { class: 'fmeta' }, meta.map((m, i) => h('span', { class: i === 0 ? 'who' : '', text: m }))), h('p', { text: f.reason })), h('div', { class: 'fa', text: f.amount ? money(f.amount) : '' }));
  }

  function cheaperCard(rep) {
    const c = rep.savings.cheaper;
    if (!c.length) return null;
    return h('section', { class: 'card sm2' }, h('div', { class: 'cardhead' }, h('h3', { text: 'Cheaper from another supplier' }), h('button', { class: 'link', type: 'button', text: 'CSV', onclick: () => download(`flow-prices-${baseName()}.csv`, M.savingsRows(rep)) })),
      h('div', { class: 'bignum' }, h('b', { text: money0(rep.savings.cheaperTotal) }), h('span', { text: ' if the dearer suppliers matched the cheapest price paid' })),
      h('ul', { class: 'insights' }, c.slice(0, 5).map((x) => h('li', { class: 'ins-save' }, h('span', { class: 'itag', text: money0(x.saving) }),
        h('span', { text: `${x.item}${x.unit ? ' (' + x.unit + ')' : ''}: ${x.best.supplier} charged ${money(x.best.price)}; ${x.others.map((o) => `${o.supplier} ${money(o.price)}`).join(', ')}.` })))),
      h('p', { class: 'fine', text: 'Matched by item name and unit. Check the items really are the same grade and pack size before you ask for a better price.' }));
  }
  function creepCard(rep) {
    const c = rep.savings.creep;
    if (!c.length) return null;
    return h('section', { class: 'card sm2' }, h('h3', { text: 'Prices that crept up' }),
      h('div', { class: 'bignum' }, h('b', { text: money0(rep.savings.creepTotal) }), h('span', { text: ' extra paid since the first price' })),
      h('ul', { class: 'insights' }, c.slice(0, 5).map((x) => h('li', { class: 'ins-warn' }, h('span', { class: 'itag', text: `+${x.pct}%` }),
        h('span', { text: `${x.supplier}: ${x.item}${x.unit ? ' (' + x.unit + ')' : ''} went from ${money(x.from)} (${niceMonth(x.since)}) to ${money(x.to)} (${niceMonth(x.until)}), ${money0(x.extra)} more on what was bought.` })))));
  }
  function spendCard(rep) {
    const top = rep.suppliers.slice(0, 7), total = rep.totals.total || 1, rest = rep.suppliers.slice(7).reduce((a, s) => a + s.total, 0);
    const bar = (name, amt) => h('div', { class: 'bar' }, h('div', { class: 'bt' }, h('span', { class: 'bn', text: name }), h('span', { class: 'ba', text: money0(amt) }), h('span', { class: 'bp', text: Math.round(amt / total * 100) + '%' })),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${Math.max(1, amt / total * 100)}%` })));
    const bars = top.map((s) => bar(s.name, s.total));
    if (rest > 0) bars.push(bar(plural(rep.suppliers.length - 7, 'other supplier'), rest));
    return h('section', { class: 'card sm2' }, h('h3', { text: 'Where the money went' }), h('div', { class: 'bars' }, bars));
  }
  function supplierCard(rep) {
    if (rep.suppliers.length < 2) return null;
    const list = (state.allSuppliers ? rep.suppliers : rep.suppliers.slice(0, 8)).slice().sort((a, b) => (b.high + b.medium) - (a.high + a.medium) || b.total - a.total);
    return h('section', { class: 'card sm2' }, h('h3', { text: 'Suppliers' }),
      h('div', { class: 'scroll' }, h('table', { class: 'ptable' }, h('thead', {}, h('tr', {}, h('th', { text: 'Supplier' }), h('th', { class: 'num', text: 'Invoices' }), h('th', { class: 'num', text: 'Billed' }), h('th', { class: 'num', text: 'To query' }))),
        h('tbody', {}, list.map((s) => h('tr', {}, h('td', { text: s.name }), h('td', { class: 'num', text: s.invoices }), h('td', { class: 'num', text: money0(s.total) }),
          h('td', { class: 'num' }, s.high + s.medium ? h('span', { class: 'tc' }, h('b', { text: s.high + s.medium })) : h('span', { class: 'dash', text: '–' }))))))),
      rep.suppliers.length > 8 ? h('button', { class: 'link more', type: 'button', text: state.allSuppliers ? 'Show fewer' : `Show all ${rep.suppliers.length}`, onclick: () => { state.allSuppliers = !state.allSuppliers; drawResults(); } }) : null);
  }

  /* ---------- start ---------- */
  async function croppedLogo() {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = window.WFC_LOGO_PNG; });
    const sx = img.width * 0.16148, sy = img.height * 0.30219, sw = img.width * (1 - 0.16148 - 0.15802), sh = img.height * (1 - 0.30219 - 0.34717);
    const c = document.createElement('canvas'); c.width = Math.round(sw); c.height = Math.round(sh);
    c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }
  const TEMPLATES = {
    invoices: [['Supplier', 'Invoice No', 'Invoice Date', 'PO No', 'Item Description', 'UOM', 'Qty', 'Unit Price (RM)', 'Amount (RM)', 'e-Invoice UUID'], ['Seri Padi Trading', 'INV-1001', '05/10/2026', 'PO-3001', 'Rice 10kg bag', 'bag', 60, '38.50', '2310.00', 'EI7000001']],
    pos: [['PO No', 'PO Date', 'Supplier', 'Item', 'UOM', 'Qty Ordered', 'Unit Price', 'Amount'], ['PO-3001', '02/10/2026', 'Seri Padi Trading', 'Rice 10kg bag', 'bag', 60, '38.50', '2310.00']],
    receipts: [['GRN No', 'Received Date', 'PO No', 'Supplier', 'Item', 'Qty Received'], ['GRN-5001', '04/10/2026', 'PO-3001', 'Seri Padi Trading', 'Rice 10kg bag', 60]],
  };

  function init() {
    croppedLogo().then((u) => { $('#brandLogo').src = u; }).catch(() => { const l = $('#brandLogo'); if (l) l.remove(); });
    const drop = $('#drop');
    drop.addEventListener('click', () => $('#file_any').click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#file_any').click(); } });
    $('#file_any').addEventListener('change', (e) => { pick(e.target.files, null); e.target.value = ''; });
    KINDS.forEach((k) => $('#file_' + k.key).addEventListener('change', (e) => { pick(e.target.files, k.key); e.target.value = ''; }));
    ['dragenter', 'dragover'].forEach((ev) => window.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'drop' || !e.relatedTarget) drop.classList.remove('over'); }));
    window.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files; if (f && f.length) pick(f, null); });
    $('#btnSample').addEventListener('click', useSample);
    $('#tplLinks').append(...KINDS.map((k) => h('button', { class: 'link', type: 'button', text: `${k.title} template`, onclick: () => download(`flow-${k.key}-template.csv`, TEMPLATES[k.key]) })));
    $('#btnAgain').addEventListener('click', reset);
    $('#btnPrint').addEventListener('click', () => window.print());
    let reopen = [];
    window.addEventListener('beforeprint', () => { reopen = Array.from(document.querySelectorAll('#results details:not([open])')); reopen.forEach((d) => d.setAttribute('open', '')); });
    window.addEventListener('afterprint', () => { reopen.forEach((d) => d.removeAttribute('open')); reopen = []; });
    refresh();
  }
  init();
})();
