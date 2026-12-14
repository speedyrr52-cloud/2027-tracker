/* Lecture de la page Wikipédia « Liste de sondages sur l'élection présidentielle française de 2027 ».
 * Transforme les tableaux HTML en données : sondages du 1er tour (avec leurs hypothèses)
 * et duels du 2nd tour. Aucune dépendance : fonctionne dans n'importe quel navigateur. */
(function (global) {
  'use strict';

  var MONTHS = [
    ['janv', 0], ['jan', 0], ['févr', 1], ['fevr', 1], ['fév', 1], ['fev', 1], ['mars', 2], ['avr', 3],
    ['mai', 4], ['juin', 5], ['juil', 6], ['août', 7], ['aout', 7], ['sept', 8], ['oct', 9],
    ['nov', 10], ['déc', 11], ['dec', 11]
  ];

  function clean(s) {
    return (s || '').replace(/ | /g, ' ').replace(/\s+/g, ' ').trim();
  }

  // Texte d'une cellule : <br> -> espace, <hr> -> « | », notes de bas de page retirées.
  function cellText(el) {
    var c = el.cloneNode(true);
    c.querySelectorAll('sup, style, .reference').forEach(function (n) { n.remove(); });
    c.querySelectorAll('br').forEach(function (n) { n.replaceWith(' '); });
    c.querySelectorAll('hr').forEach(function (n) { n.replaceWith(' | '); });
    return clean(c.textContent);
  }

  function monthIndex(word) {
    var w = word.toLowerCase().replace('.', '');
    for (var i = 0; i < MONTHS.length; i++) if (w.indexOf(MONTHS[i][0]) === 0) return MONTHS[i][1];
    return -1;
  }

  // « 10-11 décembre », « 30 nov.-2 déc. 2025 », « 1er-3 décembre 2026 » -> date de fin de terrain (UTC midi).
  function parseDate(text, ctxYear) {
    var t = clean(text).replace(/(\d)\s*er\b/g, '$1');
    var re = /(\d{1,2})?\s*([A-Za-zÀ-ÿ]{3,}\.?)/g, m, last = null;
    while ((m = re.exec(t))) {
      var mi = monthIndex(m[2]);
      if (mi >= 0) last = { idx: m.index, month: mi, day: m[1] ? +m[1] : null };
    }
    if (!last) return null;
    var day = last.day;
    if (day == null) {
      var before = t.slice(0, last.idx).match(/(\d{1,2})(?!.*\d)/);
      day = before ? +before[1] : 15;
    }
    var years = t.match(/(19|20)\d\d/g);
    var year = years ? +years[years.length - 1] : ctxYear;
    if (!year) return null;
    return Date.UTC(year, last.month, day, 12);
  }

  function splitNameParty(label) {
    var m = clean(label).match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    if (m) return { name: clean(m[1]), party: clean(m[2]) };
    return { name: clean(label), party: '' };
  }

  // Grille du tableau avec rowspan/colspan développés.
  function buildGrid(table) {
    var grid = [], rows = table.rows;
    for (var r = 0; r < rows.length; r++) {
      grid[r] = grid[r] || [];
      var col = 0, cells = rows[r].cells;
      for (var c = 0; c < cells.length; c++) {
        while (grid[r][col]) col++;
        var cell = cells[c];
        var rs = Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10) || 1);
        var cs = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
        for (var dr = 0; dr < rs && r + dr < rows.length; dr++) {
          grid[r + dr] = grid[r + dr] || [];
          for (var dc = 0; dc < cs; dc++) grid[r + dr][col + dc] = cell;
        }
        col += cs;
      }
    }
    return grid;
  }

  var SKIP_COL = /autres?|divers|abst|blanc|nsp|ne se prononce|écart|avance|marge|total/i;

  function analyseTable(table, ctxYear) {
    var grid = buildGrid(table);
    var nCols = grid.reduce(function (m, row) { return Math.max(m, row.length); }, 0);
    var headerRows = [];
    for (var r = 0; r < grid.length; r++) {
      if (table.rows[r].querySelector('th')) headerRows.push(r); else break;
    }
    if (!headerRows.length) return null;

    var cols = [];
    for (var c = 0; c < nCols; c++) {
      var label = '';
      headerRows.forEach(function (hr) {
        var cell = grid[hr][c];
        if (cell && cell.tagName === 'TH') { var t = cellText(cell); if (t) label = t; }
      });
      cols.push({ label: label });
    }
    var find = function (re) { for (var i = 0; i < cols.length; i++) if (re.test(cols[i].label)) return i; return -1; };
    var iInst = find(/sondeur|institut/i), iDate = find(/^dates?$/i), iSample = find(/chantillon/i);
    if (iInst < 0 || iDate < 0) return null;

    // Ligne de couleurs (cellules vides colorées juste sous l'en-tête).
    var colorRow = headerRows[headerRows.length - 1] + 1;
    var dataStart = colorRow;
    if (grid[colorRow]) {
      var row = table.rows[colorRow];
      var allEmpty = Array.prototype.every.call(row.cells, function (td) { return !cellText(td); });
      if (allEmpty) {
        dataStart = colorRow + 1;
        for (var cc = 0; cc < nCols; cc++) {
          var cell = grid[colorRow][cc];
          if (cell && cell.parentNode === row) cols[cc].color = cell.getAttribute('bgcolor') || '';
        }
      }
    }

    var candCols = [];
    cols.forEach(function (col, i) {
      if (i === iInst || i === iDate || i === iSample || !col.label) return;
      var np = splitNameParty(col.label);
      var generic = /^candidat/i.test(np.name);
      if (generic && !np.party) np.party = clean(np.name.replace(/^candidat/i, ''));
      candCols.push({ i: i, name: np.name, party: np.party, generic: generic, others: SKIP_COL.test(col.label), color: col.color || '' });
    });

    var rowsOut = [];
    for (var rr = dataStart; rr < grid.length; rr++) {
      var g = grid[rr];
      if (!g || !g[iInst] || !g[iDate]) continue;
      if (g[iInst] === g[nCols - 1]) continue; // ligne de note sur toute la largeur
      if (g[iInst].tagName === 'TH') continue;
      if (/r[ée]sultat|[ée]lection/i.test(cellText(g[iInst]))) continue; // vrais résultats d'élection, pas un sondage
      var date = parseDate(cellText(g[iDate]), ctxYear);
      if (!date) continue;
      var values = {}, parties = {};
      candCols.forEach(function (cc) {
        var cell = g[cc.i];
        if (!cell || cell === g[iInst]) return;
        cellText(cell).split('|').forEach(function (part) {
          var m = clean(part).match(/^(<\s*)?(\d+(?:[.,]\d+)?)\s*%?\s*(.*)$/);
          if (!m) return;
          var v = m[1] ? 0.5 : parseFloat(m[2].replace(',', '.'));
          if (!isFinite(v) || v > 100) return;
          var rest = clean(m[3]), name, party;
          if (rest && /[A-Za-zÀ-ÿ]/.test(rest)) {
            var np = splitNameParty(rest);
            name = np.name; party = np.party || (cc.others ? '' : cc.party);
          } else {
            if (cc.others || cc.generic) return;
            name = cc.name; party = cc.party;
          }
          if (!name || name.length > 40) return;
          values[name] = v; parties[name] = { party: party, color: (name === cc.name || cc.generic) ? cc.color : '' };
        });
      });
      if (!Object.keys(values).length) continue;
      rowsOut.push({ instCell: g[iInst], dateCell: g[iDate], sampleCell: iSample >= 0 ? g[iSample] : null, date: date, values: values, parties: parties });
    }
    return { cols: candCols, rows: rowsOut };
  }

  function pollMeta(row) {
    var inst = row.instCell, small = inst.querySelector('small');
    var sponsor = small ? clean(small.textContent).replace(/^pour\s+/i, '') : '';
    var c = inst.cloneNode(true);
    c.querySelectorAll('small, sup').forEach(function (n) { n.remove(); });
    var institute = clean(c.textContent).replace(/\s*pour\s.*$/i, '').replace(/\s+(?=\d)/g, ''); // « Cluster 17 » = « Cluster17 »
    var a = inst.querySelector('a[href^="http"], a[href^="//"]');
    var url = a ? a.getAttribute('href') : '';
    if (url.indexOf('//') === 0) url = 'https:' + url;
    var sample = row.sampleCell ? parseInt(cellText(row.sampleCell).replace(/\D/g, ''), 10) : NaN;
    return { institute: institute || '?', sponsor: sponsor, url: url, date: row.date, dateText: cellText(row.dateCell), sample: isFinite(sample) ? sample : null };
  }

  function parsePollPage(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var nodes = doc.querySelectorAll('h2, h3, h4, h5, h6, table.wikitable');
    var round = 0, ctxYear = null, heading = '';
    var round1 = [], round2 = {}, candidates = {};

    function noteCandidate(name, info, date) {
      var c = candidates[name] || (candidates[name] = { name: name, party: '', color: '', last: 0 });
      if (date >= c.last) {
        if (info.party) c.party = info.party;
        if (info.color) c.color = info.color;
        c.last = date;
      }
    }

    nodes.forEach(function (n) {
      if (n.tagName !== 'TABLE') {
        var t = clean(n.textContent), level = +n.tagName[1];
        if (level === 2) round = /premier tour/i.test(t) ? 1 : (/second tour/i.test(t) ? 2 : 0);
        var y = t.match(/(19|20)\d\d/);
        if (y) ctxYear = +y[0]; else if (level <= 3) ctxYear = null;
        heading = t;
        return;
      }
      if (!round) return;
      var res = analyseTable(n, ctxYear);
      if (!res || !res.rows.length) return;

      if (round === 1) {
        var byPoll = new Map();
        res.rows.forEach(function (row) {
          var key = row.instCell;
          var p = byPoll.get(key);
          if (!p) { p = pollMeta(row); p.hyps = []; byPoll.set(key, p); round1.push(p); }
          p.hyps.push(row.values);
          Object.keys(row.parties).forEach(function (nm) { noteCandidate(nm, row.parties[nm], row.date); });
        });
      } else {
        var names = res.cols.filter(function (c) { return !c.others && !c.generic; }).map(function (c) { return c.name; });
        if (names.length !== 2) return;
        var label = names.join(' – ');
        var list = round2[label] || (round2[label] = { label: label, a: names[0], b: names[1], polls: [] });
        res.rows.forEach(function (row) {
          if (row.values[names[0]] == null || row.values[names[1]] == null) return;
          var p = pollMeta(row);
          p.values = row.values;
          list.polls.push(p);
          Object.keys(row.parties).forEach(function (nm) { noteCandidate(nm, row.parties[nm], row.date); });
        });
      }
    });

    round1.forEach(function (p, i) { p.id = 'p' + i; });
    round1.sort(function (a, b) { return b.date - a.date; });
    var duels = Object.keys(round2).map(function (k) {
      round2[k].polls.sort(function (a, b) { return b.date - a.date; });
      return round2[k];
    }).filter(function (d) { return d.polls.length; });
    duels.sort(function (a, b) { return b.polls[0].date - a.polls[0].date || b.polls.length - a.polls.length; });
    return { round1: round1, duels: duels, candidates: candidates };
  }

  global.PollParser = { parsePollPage: parsePollPage, parseDate: parseDate };
})(window);
