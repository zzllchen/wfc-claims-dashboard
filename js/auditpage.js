/* Flow Audit, the page (audit.html): pick a claims file, check the columns were matched, read the findings.
   The work is in js/tabular.js (reading the file) and js/byod.js (checking it); this file only draws. Nothing here talks to a server. */
(function () {
  'use strict';
  const T = window.Tabular, A = window.Audit, B = window.Byod, S = window.Subs, C = window.Carbon;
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
  const niceMonth = (m) => (/^\d{4}-\d{2}$/.test(m || '') ? `${MON[+m.slice(5) - 1]} ${m.slice(0, 4)}` : '');
  const ICON = {
    file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 13h6M9 17h6"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>',
  };
  const CHECK_HELP = {
    'duplicate-receipt': 'The same receipt or invoice number on more than one row, by anyone, in any month.',
    'same-photo': 'The very same receipt image on two rows.',
    'duplicate-lookalike': 'The same shop, date and amount on two rows, even though the receipt numbers differ.',
    'on-leave': 'A claim dated on a day the person was on leave. A clinic visit on sick leave is not flagged.',
    'fuel-math': 'Fuel where the litres and the amount do not make a believable price a litre.',
    'big-amount': 'A line far above the usual for its type of expense.',
    'fuel-twice': 'Two fuel fills by one person on the same day.',
    'no-receipt-no': 'A row with no receipt number, so it cannot be matched against any other.',
    'date-window': 'A receipt dated in another month than the claim it is in.',
  };
  const LEVEL = { high: 'High', medium: 'Medium', low: 'Low' };

  const state = { claims: null, leave: null, sample: false, level: 'all', rep: null, built: null, lbuilt: null, mapOpen: null, leaveOpen: false, shown: {}, allPeople: false };

  /* ---------- reading a file ---------- */
  function message(text, kind) {
    const m = $('#msg');
    m.textContent = '';
    if (text) m.append(h('div', { class: 'banner ' + (kind || 'warn') }, h('span', { text }), h('button', { class: 'link', type: 'button', text: 'Dismiss', onclick: () => message('') })));
  }
  const bigSheet = (sheets) => sheets.reduce((best, s, i) => (s.rows.length > sheets[best].rows.length ? i : best), 0);
  function source(name, sheets, sheetIdx, fields) {
    const sheet = sheets[sheetIdx];
    const data = T.toTable(sheet.rows);
    if (!data.rows.length || !data.headers.length) throw new Error(`I found no rows of data in "${sheet.name}". Is the table on another sheet?`);
    return { name, sheets, sheetIdx, data, map: B.guess(data, fields) };
  }
  async function pick(kind, file) {
    if (!file) return;
    try {
      message('');
      const wb = await T.readFile(file, window.JSZip);
      const fields = kind === 'claims' ? B.CLAIM_FIELDS : B.LEAVE_FIELDS;
      state[kind] = source(wb.name, wb.sheets, bigSheet(wb.sheets), fields);
      if (kind === 'claims') { state.sample = false; state.level = 'all'; state.shown = {}; state.mapOpen = null; }
      refresh();
    } catch (e) {
      message((e && e.message) || "I couldn't read that file.");
    }
  }
  function useSample() {
    const s = B.sample();
    state.claims = { name: s.claims.name, sheets: [{ name: 'Claims', rows: [] }], sheetIdx: 0, data: s.claims, map: B.guess(s.claims, B.CLAIM_FIELDS) };
    state.leave = { name: s.leave.name, sheets: [{ name: 'Leave', rows: [] }], sheetIdx: 0, data: s.leave, map: B.guess(s.leave, B.LEAVE_FIELDS) };
    state.sample = true; state.level = 'all'; state.shown = {}; state.mapOpen = null;
    message('');
    refresh();
  }
  function reset() {
    state.claims = state.leave = state.rep = state.built = state.lbuilt = null;
    state.sample = false; state.level = 'all'; state.shown = {}; state.mapOpen = null;
    message('');
    refresh();
    window.scrollTo({ top: 0 });
  }

  /* ---------- the checking ---------- */
  const missing = (src, fields) => fields.filter((f) => f.required && src.map[f.key] < 0);
  function compute() {
    state.rep = state.built = state.lbuilt = null;
    const c = state.claims;
    if (!c || missing(c, B.CLAIM_FIELDS).length) return;
    state.built = B.buildClaims(c.data, c.map, { sample: state.sample });
    let leave = [];
    if (state.leave && !missing(state.leave, B.LEAVE_FIELDS).length) { state.lbuilt = B.buildLeave(state.leave.data, state.leave.map); leave = state.lbuilt.leave; }
    if (state.built.claims.length) state.rep = B.analyse(state.built.claims, leave, { hasReceiptColumn: c.map.receipt >= 0 });
  }

  /* ---------- drawing ---------- */
  function refresh() {
    const loaded = !!state.claims;
    $('#intro').hidden = loaded;
    $('#work').hidden = !loaded;
    $('#btnAgain').hidden = !loaded;
    if (!loaded) { $('#btnPrint').hidden = true; document.title = 'Flow Audit – what are your claims hiding?'; return; }
    compute();
    $('#btnPrint').hidden = !state.rep;
    document.title = `Flow Audit – ${state.claims.name}`;
    drawBanner(); drawFile(); drawMap(); drawLeave(); drawResults();
  }

  function drawBanner() {
    const b = $('#sampleBanner'); b.textContent = '';
    if (state.sample) b.append(h('div', { class: 'banner' }, h('span', { html: '<b>Sample data.</b> Every name, shop and receipt here is made up, with a few things wrong on purpose so you can see what Flow finds.' }), h('button', { class: 'link', type: 'button', text: 'Use my own file', onclick: () => $('#fileClaims').click() })));
  }

  function sheetPicker(kind) {
    const s = state[kind];
    if (s.sheets.length < 2) return null;
    const sel = h('select', { 'aria-label': 'Sheet', onchange: (e) => { const fields = kind === 'claims' ? B.CLAIM_FIELDS : B.LEAVE_FIELDS; try { state[kind] = source(s.name, s.sheets, +e.target.value, fields); refresh(); } catch (err) { message(err.message); e.target.value = s.sheetIdx; } } },
      s.sheets.map((sh, i) => h('option', { value: i, selected: i === s.sheetIdx }, `${sh.name} (${plural(Math.max(0, sh.rows.length - 1), 'row')})`)));
    return h('label', { class: 'sheetsel' }, h('span', { text: 'Sheet' }), sel);
  }

  function drawFile() {
    const c = state.claims, el = $('#claimsBar'); el.textContent = '';
    const built = state.built;
    const info = built ? `${plural(built.used, 'row')} read` + (built.rows > built.used ? ` of ${built.rows.toLocaleString('en-US')}` : '') : `${plural(c.data.rows.length, 'row')} in the file`;
    el.append(
      h('div', { class: 'fileinfo' }, h('span', { class: 'ficon', html: ICON.file }), h('div', {}, h('b', { text: c.name }), h('small', { text: info + (c.data.headerRow > 1 ? ` · headings on row ${c.data.headerRow}` : '') }))),
      h('div', { class: 'fileacts' }, sheetPicker('claims'), h('button', { class: 'ghost sm', type: 'button', text: state.sample ? 'Use my own file' : 'Change file', onclick: () => $('#fileClaims').click() })),
    );
  }

  /* one row of the column matcher: the field, a list of the file's columns, and a few values from the column so a wrong guess is easy to see */
  function mapRow(kind, f) {
    const src = state[kind], cur = src.map[f.key];
    const sel = h('select', { 'aria-label': f.label, class: f.required && cur < 0 ? 'need' : '', onchange: (e) => { src.map[f.key] = +e.target.value; refresh(); } },
      h('option', { value: -1, selected: cur < 0 }, f.required ? 'Choose a column…' : 'Not in my file'),
      src.data.headers.map((hd, i) => h('option', { value: i, selected: i === cur }, hd)));
    const samples = [];
    if (cur >= 0) for (let r = 0; r < src.data.rows.length && samples.length < 3; r++) { const v = src.data.rows[r].cells[cur]; if (!T.blank(v)) samples.push(String(v).length > 22 ? String(v).slice(0, 21) + '…' : String(v)); }
    return h('label', { class: 'mf' }, h('span', { class: 'ml' }, f.label, f.required ? h('i', { text: ' *' }) : null), sel, h('span', { class: 'ms', text: cur >= 0 ? `e.g. ${samples.join(' · ')}` : f.required ? 'Pick the column that holds this' : '' }));
  }

  const SHORT = { person: 'Person', date: 'Date', amount: 'Amount', category: 'Type', shop: 'Shop', receipt: 'Receipt no.', month: 'Month', litres: 'Litres' };
  function matchedText(c) {
    const got = B.CLAIM_FIELDS.filter((f) => c.map[f.key] >= 0);
    const first = got.slice(0, 3).map((f) => `${SHORT[f.key]} = ${c.data.headers[c.map[f.key]]}`);
    return first.join(' · ') + (got.length > 3 ? ` · and ${got.length - 3} more` : '');
  }

  function drawMap() {
    const c = state.claims, el = $('#claimsMap'); el.textContent = '';
    const need = missing(c, B.CLAIM_FIELDS);
    const open = state.mapOpen == null ? need.length > 0 : state.mapOpen;
    const d = h('details', { class: 'maps', open: open, ontoggle: (e) => { state.mapOpen = e.target.open; } },
      h('summary', {}, h('span', { class: 'sn', text: '1' }), h('span', { class: 'st' }, h('b', { text: need.length ? 'Tell Flow which column is which' : 'Columns matched' }),
        h('small', { text: need.length ? `Still needed: ${need.map((f) => f.label.toLowerCase()).join(', ')}` : matchedText(c) })),
        h('span', { class: 'chip ' + (need.length ? 'warn' : 'ok'), text: need.length ? 'Needs you' : 'Looks right' }), h('span', { class: 'chev', 'aria-hidden': 'true' })),
      h('div', { class: 'mgrid' }, B.CLAIM_FIELDS.map((f) => mapRow('claims', f))),
      h('p', { class: 'fine', text: 'Flow guessed these from the headings and the values. If a guess is wrong, change it and the findings update at once.' }));
    el.append(d);
  }

  function drawLeave() {
    const el = $('#leaveCard'); el.textContent = '';
    const l = state.leave;
    if (!l) {
      el.append(h('div', { class: 'leaveask' }, h('span', { class: 'sn', text: '2' }), h('div', { class: 'st' }, h('b', { text: 'Add your leave records (optional)' }), h('small', { text: 'With a leave export Flow can find claims dated on a day the person was away.' })),
        h('button', { class: 'ghost sm', type: 'button', text: 'Choose a leave file', onclick: () => $('#fileLeave').click() })));
      return;
    }
    const need = missing(l, B.LEAVE_FIELDS);
    const lb = state.lbuilt;
    const open = state.leaveOpen || need.length > 0;
    el.append(h('details', { class: 'maps', open: open, ontoggle: (e) => { state.leaveOpen = e.target.open; } },
      h('summary', {}, h('span', { class: 'sn', text: '2' }), h('span', { class: 'st' }, h('b', { text: 'Leave records' }),
        h('small', { text: `${l.name} · ${lb ? plural(lb.leave.length, 'leave period') + ' read' : need.length ? 'Pick the person and the first day' : plural(l.data.rows.length, 'row')}` })),
        h('span', { class: 'chip ' + (need.length ? 'warn' : 'ok'), text: need.length ? 'Needs you' : 'Used' }), h('span', { class: 'chev', 'aria-hidden': 'true' })),
      h('div', { class: 'leaveacts' }, sheetPicker('leave'), h('button', { class: 'ghost sm', type: 'button', text: 'Change file', onclick: () => $('#fileLeave').click() }),
        h('button', { class: 'ghost sm', type: 'button', text: 'Remove', onclick: () => { state.leave = null; refresh(); } })),
      h('div', { class: 'mgrid' }, B.LEAVE_FIELDS.map((f) => mapRow('leave', f)))));
  }

  /* ---------- the findings ---------- */
  function download(name, rows) {
    const url = URL.createObjectURL(new Blob([T.toCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  const baseName = () => (state.claims ? state.claims.name.replace(/\.[^.]+$/, '') : 'claims').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'claims';

  function lvlPill(level) { return h('span', { class: `lvlpill lvl-${level}`, text: LEVEL[level] }); }

  function drawResults() {
    const el = $('#results'); el.textContent = '';
    const c = state.claims, rep = state.rep, built = state.built;
    if (!rep) {
      el.append(h('section', { class: 'card empty' }, h('b', { text: missing(c, B.CLAIM_FIELDS).length ? 'Pick the columns above and the findings will appear here.' : 'No rows could be read with these columns.' }),
        built ? h('p', { class: 'fine', text: skippedText(built) || 'Check the date and amount columns above.' }) : null));
      return;
    }
    const cnt = rep.audit.counts;
    const tocheck = new Set(rep.audit.flags.filter((f) => f.level !== 'low' && !f.wholeClaim).map((f) => `${f.claimId}#${f.line}`)).size;      // rows with a high or medium finding, each counted once
    const t = rep.totals;
    const period = t.firstMonth === t.lastMonth ? niceMonth(t.firstMonth) : `${niceMonth(t.firstMonth)} to ${niceMonth(t.lastMonth)}`;

    // the print heading (shown only on paper)
    el.append(h('div', { class: 'printhead' }, h('b', { text: 'Flow Audit report' }), h('span', { text: `${c.name} · ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })} · prepared with Flow by WFC Systems` })));

    // the headline
    el.append(h('section', { class: 'card headline' },
      h('div', { class: 'hl-main' },
        h('span', { class: 'hl-k', text: 'The result' }),
        tocheck
          ? h('h2', {}, `Flow found ${plural(tocheck, 'row')} to check, `, h('span', { class: 'hl-amt', text: `${money0(rep.audit.atRisk)} in all` }))
          : h('h2', {}, cnt.low ? 'Nothing serious. A few small notes.' : 'Every line passed.'),
        h('p', { text: `${plural(t.lines, 'row')} from ${plural(t.people, 'person', 'people')} · ${period} · ${money(t.total)} claimed. “To check” means a person should look at the row. It does not mean anything is wrong.` })),
      h('div', { class: 'hl-tiles' }, ['high', 'medium', 'low'].map((lv) => h('button', { type: 'button', class: `hl-tile lvl-${lv}` + (state.level === lv ? ' on' : ''), 'aria-pressed': state.level === lv ? 'true' : 'false',
        onclick: () => { state.level = state.level === lv ? 'all' : lv; drawResults(); } }, h('b', { text: cnt[lv] }), h('span', { text: LEVEL[lv] }))))));

    // what was left out, and what Flow could not check
    const notes = rep.notes.slice();
    const sk = skippedText(built); if (sk) notes.unshift(sk);
    if (state.lbuilt && state.lbuilt.skipped.noDate + state.lbuilt.skipped.noPerson) notes.push(`${plural(state.lbuilt.skipped.noDate + state.lbuilt.skipped.noPerson, 'leave row')} could not be read (no person or no date).`);
    if (notes.length) el.append(h('ul', { class: 'notes' }, notes.map((n) => h('li', { text: n }))));

    el.append(findingsCard(rep));

    const cards = [softwareCard(rep), carbonCard(rep), spendCard(rep), peopleCard(rep)].filter(Boolean);
    el.append(h('div', { class: 'cards2' }, cards));

    el.append(h('section', { class: 'card about' },
      h('b', { text: 'How to read this' }),
      h('p', { text: 'Flow marks rows for a person to look at. It never says someone did something wrong, and it changes nothing in your file. Every finding names the row so you can find it in your own system. All the checks run inside this page, with no AI and no upload, so the same file always gives the same result.' }),
      h('p', { text: 'This is a one-off check on a file. WFC Systems can run the same checks on every claim as it is submitted, add the checks your own policy needs, and connect the result to your accounting system.' })));
  }

  function skippedText(b) {
    if (!b) return '';
    const s = b.skipped, parts = [];
    if (s.noDate) parts.push(`${plural(s.noDate, 'row')} without a readable date`);
    if (s.noAmount) parts.push(`${plural(s.noAmount, 'row')} without an amount`);
    if (s.credit) parts.push(`${plural(s.credit, 'credit or refund')}`);
    if (s.noPerson) parts.push(`${plural(s.noPerson, 'row')} without a name`);
    if (s.totals) parts.push(`${plural(s.totals, 'total row')}`);
    return parts.length ? `Left out of the check: ${parts.join(', ')}.` : '';
  }

  function findingsCard(rep) {
    const flags = rep.audit.flags.filter((f) => state.level === 'all' || f.level === state.level);
    const head = h('div', { class: 'fhead' },
      h('div', {}, h('h3', { text: 'What Flow found' }), h('small', { text: state.level === 'all' ? `${plural(rep.audit.flags.length, 'finding')} on ${plural(new Set(rep.audit.flags.map((f) => f.claimId + '#' + f.line)).size, 'row')}` : `${plural(flags.length, LEVEL[state.level].toLowerCase() + ' finding')}. Click the number again to see all.` })),
      h('div', { class: 'fbtns' },
        h('button', { class: 'ghost sm', type: 'button', onclick: () => download(`flow-audit-${baseName()}.csv`, A.csvRows(rep.audit, { rows: true })) }, h('span', { class: 'bico', html: ICON.down }), 'Findings (CSV)')));
    const card = h('section', { class: 'card findings' }, head);
    if (!flags.length) { card.append(h('p', { class: 'nofind', text: rep.audit.flags.length ? 'No findings at this level.' : 'Nothing found. Every row passed the checks.' })); return card; }

    const groups = new Map();
    flags.forEach((f) => { if (!groups.has(f.check)) groups.set(f.check, []); groups.get(f.check).push(f); });
    const rank = (list) => Math.min(...list.map((f) => A.LEVELS.indexOf(f.level)));
    const ordered = Array.from(groups.entries()).sort((a, b) => rank(a[1]) - rank(b[1]) || b[1].length - a[1].length);
    ordered.forEach(([check, list], gi) => {
      const lv = A.LEVELS[rank(list)];
      const sum = list.reduce((a, f) => a + (f.wholeClaim ? 0 : f.amount), 0);
      const cap = state.shown[check] || 12;
      card.append(h('details', { class: `fgroup lvl-${lv}`, open: gi === 0 || ordered.length <= 3 },
        h('summary', {}, h('span', { class: 'gdot' }), h('span', { class: 'gt' }, h('b', { text: A.CHECK[check] || check }), h('small', { text: CHECK_HELP[check] || '' })),
          h('span', { class: 'gn', text: plural(list.length, 'row') }), h('span', { class: 'ga', text: money0(sum) }), h('span', { class: 'chev', 'aria-hidden': 'true' })),
        h('div', { class: 'flist' }, list.slice(0, cap).map(flagRow),
          list.length > cap ? h('button', { class: 'link more', type: 'button', text: `Show ${Math.min(40, list.length - cap)} more of ${list.length - cap}`, onclick: () => { state.shown[check] = cap + 40; drawResults(); } }) : null)));
    });
    return card;
  }
  function flagRow(f) {
    const meta = [f.staff, `row ${f.line}`, niceDate(f.date), f.shop, f.category].filter(Boolean);
    return h('div', { class: `frow lvl-${f.level}` },
      h('div', { class: 'fl' }, lvlPill(f.level)),
      h('div', { class: 'fm' }, h('div', { class: 'fmeta' }, meta.map((m, i) => h('span', { class: i === 0 ? 'who' : '', text: m }))), h('p', { text: f.reason })),
      h('div', { class: 'fa', text: f.wholeClaim ? '' : money(f.amount) }));
  }

  function softwareCard(rep) {
    const s = rep.subs;
    if (!s.tools.length) return h('section', { class: 'card sm2' }, h('h3', { text: 'Software and AI tools' }), h('p', { class: 'muted', text: 'No software or AI subscriptions were found in these claims.' }));
    const lvName = { bad: 'Check', save: 'Could save', warn: 'Watch', info: 'Tip' };
    return h('section', { class: 'card sm2' },
      h('div', { class: 'cardhead' }, h('h3', { text: 'Software and AI tools' }), h('button', { class: 'link', type: 'button', text: 'CSV', onclick: () => download(`flow-software-${baseName()}.csv`, S.csvRows(s)) })),
      h('div', { class: 'bignum' }, h('b', { text: money0(s.totals.yearly) }), h('span', { text: ` a year across ${plural(s.totals.tools, 'tool')}, at the latest price paid` })),
      s.totals.overlapYear ? h('p', { class: 'save', text: `${money0(s.totals.overlapYear)} a year could be saved where several people pay for the same tool.` }) : null,
      h('ul', { class: 'insights' }, s.insights.slice(0, 5).map((i) => h('li', { class: 'ins-' + i.level }, h('span', { class: 'itag', text: lvName[i.level] }), h('span', { text: i.text })))),
      h('div', { class: 'tools' }, s.tools.slice(0, 6).map((t) => h('span', { class: 'toolchip' + (t.personal ? ' personal' : ''), text: `${t.name} · ${plural(t.payers.length, 'person', 'people')}` }))));
  }

  function carbonCard(rep) {
    const c = rep.carbon;
    if (!c.slips) return null;
    return h('section', { class: 'card sm2 carbon' },
      h('div', { class: 'cardhead' }, h('h3', { text: 'Fuel and carbon' }), h('button', { class: 'link', type: 'button', text: 'CSV', onclick: () => download(`flow-carbon-${baseName()}.csv`, C.csvRows(state.built.claims)) })),
      h('div', { class: 'bignum' }, h('b', { text: C.weight(c.kg) }), h('span', { text: ` CO₂e from ${plural(c.slips, 'fuel row')}` })),
      h('p', { class: 'muted', text: c.estimated ? `${c.estimated} of them had no litres, so the litres were estimated from the amount.` : 'Litres come from the file.' }),
      h('p', { class: 'fine', text: `${C.SCOPE}. ${C.METHOD}` }));
  }

  function spendCard(rep) {
    const top = rep.spend.slice(0, 7), total = rep.totals.total || 1;
    const rest = rep.spend.slice(7).reduce((a, s) => a + s.total, 0);
    const bars = top.map((s) => h('div', { class: 'bar' }, h('div', { class: 'bt' }, h('span', { class: 'bn', text: s.name }), h('span', { class: 'ba', text: money0(s.total) }), h('span', { class: 'bp', text: Math.round(s.share * 100) + '%' })),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${Math.max(1, s.share * 100)}%` }))));
    if (rest > 0) bars.push(h('div', { class: 'bar' }, h('div', { class: 'bt' }, h('span', { class: 'bn', text: `${plural(rep.spend.length - 7, 'other type')}` }), h('span', { class: 'ba', text: money0(rest) }), h('span', { class: 'bp', text: Math.round(rest / total * 100) + '%' })),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${Math.max(1, rest / total * 100)}%` }))));
    return h('section', { class: 'card sm2' }, h('h3', { text: 'Where the money went' }), h('div', { class: 'bars' }, bars));
  }

  function peopleCard(rep) {
    const list = state.allPeople ? rep.people : rep.people.slice(0, 8);
    if (rep.people.length < 2) return null;
    return h('section', { class: 'card sm2' }, h('h3', { text: 'People' }),
      h('div', { class: 'scroll' }, h('table', { class: 'ptable' },
        h('thead', {}, h('tr', {}, h('th', { text: 'Person' }), h('th', { class: 'num', text: 'Rows' }), h('th', { class: 'num', text: 'Claimed' }), h('th', { class: 'num', text: 'To check' }))),
        h('tbody', {}, list.map((p) => h('tr', {}, h('td', { text: p.name }), h('td', { class: 'num', text: p.lines }), h('td', { class: 'num', text: money0(p.total) }),
          h('td', { class: 'num' }, p.high + p.medium ? h('span', { class: 'tc' }, h('b', { text: p.high + p.medium }), p.atRisk ? h('small', { text: money0(p.atRisk) }) : null) : h('span', { class: 'dash', text: '–' }))))))),
      rep.people.length > 8 ? h('button', { class: 'link more', type: 'button', text: state.allPeople ? 'Show fewer' : `Show all ${rep.people.length}`, onclick: () => { state.allPeople = !state.allPeople; drawResults(); } }) : null);
  }

  /* ---------- start ---------- */
  async function croppedLogo() {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = window.WFC_LOGO_PNG; });
    const sx = img.width * 0.16148, sy = img.height * 0.30219, sw = img.width * (1 - 0.16148 - 0.15802), sh = img.height * (1 - 0.30219 - 0.34717);
    const c = document.createElement('canvas'); c.width = Math.round(sw); c.height = Math.round(sh);
    c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  function init() {
    croppedLogo().then((u) => { $('#brandLogo').src = u; }).catch(() => { const l = $('#brandLogo'); if (l) l.remove(); });
    const drop = $('#drop');
    drop.addEventListener('click', () => $('#fileClaims').click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#fileClaims').click(); } });
    $('#fileClaims').addEventListener('change', (e) => { pick('claims', e.target.files[0]); e.target.value = ''; });
    $('#fileLeave').addEventListener('change', (e) => { pick('leave', e.target.files[0]); e.target.value = ''; });
    // a file dropped anywhere on the page is read, and never opened by the browser itself
    ['dragenter', 'dragover'].forEach((ev) => window.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => window.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'drop' || e.target === document.documentElement || !e.relatedTarget) drop.classList.remove('over'); }));
    window.addEventListener('drop', (e) => { const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) pick(state.claims && e.target.closest && e.target.closest('#leaveCard') ? 'leave' : 'claims', f); });
    $('#btnSample').addEventListener('click', useSample);
    $('#btnTemplate').addEventListener('click', () => download('flow-audit-template.csv', B.templateRows()));
    $('#btnAgain').addEventListener('click', reset);
    $('#btnPrint').addEventListener('click', () => window.print());
    // on paper every group of findings is open
    let reopen = [];
    window.addEventListener('beforeprint', () => { reopen = Array.from(document.querySelectorAll('#results details:not([open])')); reopen.forEach((d) => d.setAttribute('open', '')); });
    window.addEventListener('afterprint', () => { reopen.forEach((d) => d.removeAttribute('open')); reopen = []; });
    refresh();
  }
  init();
})();
