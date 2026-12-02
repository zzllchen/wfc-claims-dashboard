/* Reads somebody else's spreadsheet in the browser: an .xlsx or a .csv, into rows of cells. Nothing is sent anywhere.
   Also the small helpers that turn what people type into cells into usable values: dates (day first, the Malaysian way, unless the file proves otherwise),
   amounts ("RM 1,234.50", "(12.00)"), and which row holds the column headings.
   .xlsx is a zip of XML files: read here with the zip reader already in the dashboard (vendor/jszip.min.js), no other library. */
(function (root) {
  'use strict';
  const MONTH3 = { jan: 1, feb: 2, mar: 3, mac: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7, aug: 8, ogo: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, dis: 12 };
  const pad = (n) => String(n).padStart(2, '0');
  const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '');

  /* ---------- dates ---------- */
  function iso(y, m, d) {
    y = +y; m = +m; d = +d;
    if (y < 100) y += 2000;
    if (!(y >= 1990 && y <= 2100) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= daysIn(y, m))) return '';
    return `${y}-${pad(m)}-${pad(d)}`;
  }
  // Excel's day numbers: 1 = 1 Jan 1900 (with its famous leap-day mistake), or 1 Jan 1904 in old Mac files
  function serialToIso(n, date1904) {
    if (!(n >= 1)) return '';
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const t = new Date(base + Math.floor(n) * 86400000);
    return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  /* "dmy" or "mdy": which of the two numbers in 05/10/2026 is the day. Settled by any value that cannot be read the other way; day first when nothing says. */
  function detectOrder(values) {
    let dmy = 0, mdy = 0;
    (values || []).forEach((v) => {
      const m = typeof v === 'string' && /^\s*(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})/.exec(v);
      if (!m) return;
      if (+m[1] > 12 && +m[2] <= 12) dmy++; else if (+m[2] > 12 && +m[1] <= 12) mdy++;
    });
    return mdy > dmy ? 'mdy' : 'dmy';
  }
  /* any usual way of writing a date -> "2026-10-05", or "" when it is not one */
  function parseDate(v, order, date1904) {
    if (blank(v)) return '';
    if (typeof v === 'number') return v > 20000 && v < 80000 ? serialToIso(v, date1904) : '';
    const s = String(v).trim();
    let m;
    if ((m = /^(\d{4})[\-\/.](\d{1,2})[\-\/.](\d{1,2})(?:$|[T\s])/.exec(s))) return iso(m[1], m[2], m[3]);
    if ((m = /^(\d{1,2})[\-\/.](\d{1,2})[\-\/.](\d{2}|\d{4})(?:$|[T\s,])/.exec(s))) return order === 'mdy' ? iso(m[3], m[1], m[2]) : iso(m[3], m[2], m[1]);
    if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-\/,.]+([A-Za-z]{3,})\.?[\s\-\/,.]+(\d{2}|\d{4})\b/.exec(s.replace(/^[A-Za-z]{3,9},?\s+(?=\d)/, '')))) {
      const mo = MONTH3[m[2].slice(0, 3).toLowerCase()];
      return mo ? iso(m[3], mo, m[1]) : '';
    }
    if ((m = /^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/.exec(s))) {
      const mo = MONTH3[m[1].slice(0, 3).toLowerCase()];
      return mo ? iso(m[3], mo, m[2]) : '';
    }
    if (/^\d{5}(\.\d+)?$/.test(s)) return parseDate(Number(s), order, date1904);
    return '';
  }
  /* a claim month column: "2026-10", "Oct 2026", "October", "10/2026" -> "2026-10" ("" when it cannot be told; a bare month name takes the year given) */
  function parseMonth(v, year) {
    if (blank(v)) return '';
    if (typeof v === 'number') { const d = serialToIso(v); return d ? d.slice(0, 7) : ''; }
    const s = String(v).trim();
    let m;
    if ((m = /^(\d{4})[\-\/.](\d{1,2})$/.exec(s))) return +m[2] >= 1 && +m[2] <= 12 ? `${m[1]}-${pad(m[2])}` : '';
    if ((m = /^(\d{1,2})[\-\/.](\d{4})$/.exec(s))) return +m[1] >= 1 && +m[1] <= 12 ? `${m[2]}-${pad(m[1])}` : '';
    if ((m = /^([A-Za-z]{3,})\.?[\s\-\/,.]*(\d{2}|\d{4})?$/.exec(s))) {
      const mo = MONTH3[m[1].slice(0, 3).toLowerCase()], y = m[2] ? (m[2].length === 2 ? 2000 + +m[2] : +m[2]) : year;
      return mo && y ? `${y}-${pad(mo)}` : '';
    }
    const d = parseDate(s, 'dmy');
    return d ? d.slice(0, 7) : '';
  }

  /* ---------- amounts ---------- */
  function parseAmount(v) {
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    if (blank(v)) return NaN;
    let s = String(v).trim();
    const neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bcr\b/i.test(s);
    s = s.replace(/[^\d.,]/g, '');
    if (!/\d/.test(s)) return NaN;
    const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
    if (lastDot >= 0 && lastComma >= 0) s = lastDot > lastComma ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
    else if (lastComma >= 0) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
    else if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
    const n = parseFloat(s);
    return isFinite(n) ? (neg ? -n : n) : NaN;
  }

  /* ---------- csv ---------- */
  function parseCsv(text) {
    let t = String(text || '').replace(/^﻿/, '');
    // the separator is whichever of , ; tab | is most common in the first lines (Excel in Malaysia saves with a comma; some regions with a semicolon)
    const head = t.split(/\r?\n/).slice(0, 6).join('\n').replace(/"[^"]*"/g, '');
    const sep = [',', ';', '\t', '|'].map((c) => [c, head.split(c).length - 1]).sort((a, b) => b[1] - a[1])[0];
    const delim = sep[1] > 0 ? sep[0] : ',';
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (q) {
        if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function toCsv(rows) {
    const cell = (v) => {
      let s = v == null ? '' : String(v);
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;          // text that Excel would run as a formula stays text
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  /* ---------- xlsx ---------- */
  const unxml = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  const attr = (tag, name) => { const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag); return m ? unxml(m[1]) : ''; };
  const textOf = (xml) => { let out = ''; const re = /<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g; let m; while ((m = re.exec(xml))) out += unxml(m[1] || ''); return out; };
  const colIndex = (letters) => { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  // number formats that show a date: Excel's built-in ids, and custom formats with d, m or y outside quotes and brackets
  const BUILTIN_DATE = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
  const looksLikeDate = (code) => { const c = String(code).replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, ''); return /[dmy]/i.test(c) && !/^\s*(general|0|#)/i.test(c); };

  async function readXlsx(buffer, JSZip) {
    const zip = await JSZip.loadAsync(buffer);
    const read = async (path) => { const f = zip.file(path); return f ? f.async('string') : ''; };
    const wb = await read('xl/workbook.xml');
    if (!wb) throw new Error("This doesn't look like an Excel workbook (.xlsx).");
    const rels = await read('xl/_rels/workbook.xml.rels');
    const relTarget = {};
    (rels.match(/<Relationship\b[^>]*>/g) || []).forEach((r) => { relTarget[attr(r, 'Id')] = attr(r, 'Target'); });
    const date1904 = /<workbookPr\b[^>]*date1904="(1|true)"/i.test(wb);
    const shared = [];
    const ss = await read('xl/sharedStrings.xml');
    (ss.match(/<(?:\w+:)?si\b[\s\S]*?<\/(?:\w+:)?si>/g) || []).forEach((si) => shared.push(textOf(si.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, ''))));
    const styles = await read('xl/styles.xml');
    const custom = {};
    (styles.match(/<numFmt\b[^>]*>/g) || []).forEach((n) => { custom[attr(n, 'numFmtId')] = attr(n, 'formatCode'); });
    const xfs = (/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles) || [, ''])[1];
    const isDateStyle = (xfs.match(/<xf\b[^>]*?(?:\/>|>)/g) || []).map((x) => { const id = +attr(x, 'numFmtId'); return BUILTIN_DATE.has(id) || (custom[id] != null && looksLikeDate(custom[id])); });

    const sheets = [];
    const sheetTags = wb.match(/<(?:\w+:)?sheet\b[^>]*>/g) || [];
    for (const tag of sheetTags) {
      if (/state="(hidden|veryHidden)"/.test(tag)) continue;
      const rid = attr(tag, 'r:id') || attr(tag, 'id');
      let target = relTarget[rid] || '';
      target = target.replace(/^\//, '');
      const path = target.startsWith('xl/') ? target : 'xl/' + target;
      const xml = await read(path);
      if (!xml) continue;
      const rows = [];
      const rowRe = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
      let rm, auto = 0;
      while ((rm = rowRe.exec(xml))) {
        const rn = +attr(rm[1], 'r') || ++auto;
        auto = rn;
        const cells = [];
        const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
        let cm, next = 0;
        while ((cm = cellRe.exec(rm[2] || ''))) {
          const ref = /^([A-Z]+)/.exec(attr(cm[1], 'r'));
          const ci = ref ? colIndex(ref[1]) : next;
          next = ci + 1;
          const type = attr(cm[1], 't'), style = +attr(cm[1], 's') || 0, body = cm[2] || '';
          const vm = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body);
          let val = '';
          if (type === 's') val = vm ? (shared[+vm[1]] != null ? shared[+vm[1]] : '') : '';
          else if (type === 'inlineStr') val = textOf(body);
          else if (type === 'str' || type === 'e') val = vm ? unxml(vm[1]) : '';
          else if (type === 'b') val = vm && vm[1] === '1' ? 'TRUE' : 'FALSE';
          else if (vm && vm[1] !== '') {
            const n = Number(vm[1]);
            val = isDateStyle[style] && n >= 1 ? (serialToIso(n, date1904) || n) : n;
          }
          cells[ci] = val;
        }
        for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
        rows[rn - 1] = cells;
      }
      for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = [];
      sheets.push({ name: attr(tag, 'name'), rows });
    }
    if (!sheets.length) throw new Error('No sheet with data was found in this workbook.');
    return { sheets, date1904 };
  }

  /* a file the person picked -> { name, sheets: [{ name, rows }] } */
  async function readFile(file, JSZip) {
    const name = file.name || 'file';
    if (file.size > 30 * 1024 * 1024) throw new Error('That file is over 30 MB. Please send a smaller export (one year at a time works well).');
    if (/\.xls$/i.test(name)) throw new Error('This is an old Excel file (.xls). Please open it in Excel and use Save As ▸ Excel Workbook (.xlsx) or CSV.');
    if (/\.pdf$/i.test(name)) throw new Error('A PDF cannot be read as a table. Please export the claims as Excel (.xlsx) or CSV from your system.');
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf.slice(0, 4));
    if (head[0] === 0x50 && head[1] === 0x4b) {                    // "PK": a zip, so an .xlsx
      if (!JSZip) throw new Error('The Excel reader did not load. Please reload the page.');
      const wb = await readXlsx(buf, JSZip);
      return { name, sheets: wb.sheets };
    }
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(buf);      // an older Excel "CSV" is not UTF-8
    return { name, sheets: [{ name: 'Sheet1', rows: parseCsv(text) }] };
  }

  /* ---------- finding the table in a sheet ---------- */
  const numeric = (v) => typeof v === 'number' || (typeof v === 'string' && /^[\s\-+(]*(rm|myr)?\s*[\d.,]+\s*\)?\s*$/i.test(v));
  const letters = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
  /* The row with the column headings is the first of the top rows that is mostly words. Titles above it ("Expense report, October") are skipped.
     Returns { headers, rows: [{ no (the row number in the file), cells }], headerRow } */
  function toTable(sheetRows) {
    const top = (sheetRows || []).slice(0, 30);
    const score = top.map((r) => {
      const cells = r.filter((c) => !blank(c));
      const words = cells.filter((c) => typeof c === 'string' && !numeric(c) && !parseDate(c, 'dmy'));
      return words.length >= 2 && words.length >= 0.6 * cells.length ? words.length : 0;
    });
    const best = Math.max(0, ...score);
    const hi = best ? score.findIndex((s) => s >= 0.8 * best) : 0;
    const width = Math.max(0, ...(sheetRows || []).slice(hi, hi + 400).map((r) => r.length));
    const seen = {};
    const headers = [];
    for (let i = 0; i < width; i++) {
      let h = blank((sheetRows[hi] || [])[i]) ? '' : String(sheetRows[hi][i]).replace(/\s+/g, ' ').trim();
      if (!h) h = `Column ${letters(i)}`;
      seen[h] = (seen[h] || 0) + 1;
      headers.push(seen[h] > 1 ? `${h} (${seen[h]})` : h);
    }
    const rows = [];
    for (let i = hi + 1; i < (sheetRows || []).length; i++) {
      const cells = sheetRows[i] || [];
      if (cells.every(blank)) continue;
      rows.push({ no: i + 1, cells });
    }
    return { headers, rows, headerRow: hi + 1 };
  }

  const api = { parseDate, parseMonth, parseAmount, detectOrder, serialToIso, parseCsv, toCsv, readXlsx, readFile, toTable, blank, numeric, letters };
  root.Tabular = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
