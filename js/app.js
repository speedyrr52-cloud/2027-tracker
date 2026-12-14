/* Tableau de bord : récupère la page Wikipédia, la met en cache, et dessine les graphiques.
 * Se met à jour tout seul toutes les 30 minutes tant que la page est ouverte. */
(function () {
  'use strict';

  var PAGE = "Liste de sondages sur l'élection présidentielle française de 2027";
  var API = 'https://fr.wikipedia.org/w/api.php';
  var CACHE_KEY = 'sondages2027:v1';
  var PARSER_VERSION = 3; // à augmenter quand parser.js change
  var SEEN_KEY ='sondages2027:lastSeenPoll';
  var REFRESH_MS = 30 * 60 * 1000;
  var DAY = 86400000;
  var WINDOW = 30 * DAY;

  // Une couleur fixe par candidat (palette validée pour le daltonisme, 8 couleurs max).
  // Couleur préférée (numéro de couleur) des principaux candidats.
  var KNOWN_SLOTS = { 'Le Pen': 1, 'Bardella': 7, 'Philippe': 2, 'Retailleau': 3, 'Lisnard': 3, 'Attal': 4, 'Glucksmann': 5, 'Zemmour': 6, 'Mélenchon': 8 };

  var prevSeen = localStorage.getItem(SEEN_KEY); // dernier sondage vu à la visite précédente
  var state = { cache: null, days: 182, excluded: {}, hidden: {}, hyp: 0, duel: null, slots: {}, charts: {} };

  // ---------- utilitaires ----------
  function $(id) { return document.getElementById(id); }
  function el(tag, attrs, children) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') e.textContent = attrs[k];
      else if (k === 'class') e.className = attrs[k];
      else if (k === 'style') e.style.cssText = attrs[k];
      else e.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c != null) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function fmt(v, d) { return v == null ? '—' : v.toLocaleString('fr-FR', { minimumFractionDigits: d == null ? 1 : d, maximumFractionDigits: d == null ? 1 : d }); }
  function pct(v) { return v == null ? '—' : v.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %'; }
  function dShort(ts) { return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
  function dMonth(ts) { return new Date(ts).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit', timeZone: 'UTC' }); }
  function css(name) { return getComputedStyle(document.querySelector('.viz-root')).getPropertyValue(name).trim(); }
  function alpha(hex, a) {
    var h = hex.replace('#', ''); if (h.length === 3) h = h.replace(/(.)/g, '$1$1');
    var n = parseInt(h, 16); return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function colorOf(name) { var s = state.slots[name]; return s ? css('--s' + s) : css('--neutral'); }
  function partyOf(name) { var c = state.cache && state.cache.data.candidates[name]; return c && c.party ? c.party : ''; }
  function mean(arr) { return arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : null; }

  // Moyenne d'un candidat dans un sondage (sur les hypothèses où il est testé).
  function pollValue(p, name) {
    var v = []; p.hyps.forEach(function (h) { if (h[name] != null) v.push(h[name]); });
    return mean(v);
  }
  function windowAvg(polls, name, end) {
    var v = [];
    polls.forEach(function (p) { if (p.date > end - WINDOW && p.date <= end) { var x = pollValue(p, name); if (x != null) v.push(x); } });
    return { avg: mean(v), n: v.length };
  }

  // ---------- données ----------
  function filteredPolls() {
    return state.cache.data.round1.filter(function (p) { return !state.excluded[p.institute]; });
  }
  function periodStart(latest) { return state.days ? latest - state.days * DAY : 0; }

  // Les 8 candidats en tête (sur 60 jours, au moins 3 sondages) reçoivent une couleur.
  // Chacun garde sa couleur préférée si elle est libre : les couleurs ne changent pas d'un jour à l'autre.
  function assignSlots(data) {
    var present = {};
    data.round1.forEach(function (p) { p.hyps.forEach(function (h) { Object.keys(h).forEach(function (n) { present[n] = true; }); }); });
    var latest = data.round1.length ? data.round1[0].date : Date.now();
    var top = Object.keys(present).map(function (n) {
      var v = [];
      data.round1.forEach(function (p) { if (p.date > latest - 2 * WINDOW) { var x = pollValue(p, n); if (x != null) v.push(x); } });
      return { n: n, v: mean(v) || 0, k: v.length };
    }).filter(function (o) { return o.k >= 3; }).sort(function (a, b) { return b.v - a.v; }).slice(0, 8);
    var slots = {}, used = {};
    top.forEach(function (o) { var s = KNOWN_SLOTS[o.n]; if (s && !used[s]) { slots[o.n] = s; used[s] = true; } });
    top.forEach(function (o) {
      if (slots[o.n]) return;
      for (var s = 1; s <= 8; s++) if (!used[s]) { slots[o.n] = s; used[s] = true; break; }
    });
    state.slots = slots;
  }

  // ---------- récupération ----------
  function setStatus(text, err) { var s = $('status'); s.textContent = text; s.classList.toggle('err', !!err); }

  function statusText() {
    var c = state.cache; if (!c) return '';
    var rev = new Date(c.revTimestamp).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    var chk = new Date(c.checkedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    return 'Source modifiée le ' + rev + ' · vérifié à ' + chk;
  }

  async function getJSON(params) {
    var url = API + '?' + new URLSearchParams(Object.assign({ format: 'json', formatversion: '2', origin: '*' }, params));
    var r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  var busy = false;
  async function refresh(force) {
    if (busy) return; busy = true;
    $('main').classList.add('loading');
    setStatus('Vérification des nouveaux sondages…');
    try {
      var q = await getJSON({ action: 'query', prop: 'revisions', rvprop: 'ids|timestamp', titles: PAGE });
      var rev = q.query.pages[0].revisions[0];
      if (!force && state.cache && state.cache.revid === rev.revid) {
        state.cache.checkedAt = Date.now(); save();
      } else {
        setStatus('Téléchargement des sondages…');
        var p = await getJSON({ action: 'parse', page: PAGE, prop: 'text|revid' });
        var data = PollParser.parsePollPage(p.parse.text);
        if (!data.round1.length) throw new Error('aucun sondage reconnu dans la page');
        state.cache = { v: PARSER_VERSION, revid: p.parse.revid || rev.revid, revTimestamp: rev.timestamp, checkedAt: Date.now(), data: data };
        save();
        render();
      }
      setStatus(statusText());
    } catch (e) {
      console.error(e);
      setStatus(state.cache ? 'Hors ligne : affichage des dernières données connues (' + statusText() + ')' : 'Impossible de charger les sondages : ' + e.message, true);
    } finally {
      busy = false;
      $('main').classList.remove('loading');
    }
  }
  function save() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.cache)); } catch (e) { /* stockage plein : sans gravité */ } }
  function load() {
    try {
      var c = JSON.parse(localStorage.getItem(CACHE_KEY));
      return c && c.v === PARSER_VERSION ? c : null; // lecteur modifié -> on relit la page
    } catch (e) { return null; }
  }

  // ---------- rendu ----------
  function render() {
    if (!state.cache) return;
    assignSlots(state.cache.data);
    renderInstituteFilter();
    var polls = filteredPolls();
    if (!polls.length) { $('latest-meta').textContent = 'Aucun sondage avec ces filtres.'; return; }
    renderLatest(polls);
    var ranking = renderRanking(polls);
    renderTrend(polls, ranking);
    renderMultiples(polls, ranking);
    renderDuels();
    renderPollTable(polls, ranking);
  }

  function renderInstituteFilter() {
    var counts = {};
    state.cache.data.round1.forEach(function (p) { counts[p.institute] = (counts[p.institute] || 0) + 1; });
    var names = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    var box = $('inst-list'); box.textContent = '';
    var all = el('button', { type: 'button', text: 'Tous' }), none = el('button', { type: 'button', text: 'Aucun' });
    all.onclick = function () { state.excluded = {}; render(); };
    none.onclick = function () { names.forEach(function (n) { state.excluded[n] = true; }); render(); };
    box.appendChild(el('div', { class: 'actions' }, [all, none]));
    names.forEach(function (n) {
      var cb = el('input', { type: 'checkbox' }); cb.checked = !state.excluded[n];
      cb.onchange = function () { if (cb.checked) delete state.excluded[n]; else state.excluded[n] = true; render(); };
      box.appendChild(el('label', null, [cb, n, el('span', { class: 'count', text: String(counts[n]) })]));
    });
    var off = names.filter(function (n) { return state.excluded[n]; }).length;
    $('inst-summary').textContent = off ? (names.length - off) + ' sur ' + names.length : 'tous';
  }

  function renderLatest(polls) {
    var p = polls[0];
    var newest = state.cache.data.round1[0], key = newest.institute + '|' + newest.date;
    $('new-badge').hidden = !(prevSeen && prevSeen !== key && p === newest);
    localStorage.setItem(SEEN_KEY, key);

    var meta = $('latest-meta'); meta.textContent = '';
    meta.appendChild(el('strong', { text: p.institute }));
    if (p.sponsor) meta.appendChild(document.createTextNode(' pour ' + p.sponsor));
    meta.appendChild(document.createTextNode(' · terrain ' + p.dateText + ' ' + new Date(p.date).getUTCFullYear()));
    if (p.sample) meta.appendChild(document.createTextNode(' · ' + p.sample.toLocaleString('fr-FR') + ' personnes'));
    if (p.url) { meta.appendChild(document.createTextNode(' · ')); meta.appendChild(el('a', { href: p.url, target: '_blank', rel: 'noopener', text: 'Notice' })); }

    if (state.hyp >= p.hyps.length) state.hyp = 0;
    var tabs = $('latest-tabs'); tabs.textContent = '';
    if (p.hyps.length > 1) {
      p.hyps.forEach(function (h, i) {
        var b = el('button', { type: 'button', role: 'tab', 'aria-selected': String(i === state.hyp), text: 'Hypothèse ' + (i + 1) });
        b.title = Object.keys(h).join(', ');
        b.onclick = function () { state.hyp = i; renderLatest(filteredPolls()); };
        tabs.appendChild(b);
      });
    }
    var h = p.hyps[state.hyp];
    var names = Object.keys(h).sort(function (a, b) { return h[b] - h[a]; });
    var max = Math.max.apply(null, names.map(function (n) { return h[n]; }).concat([1]));
    var bars = $('latest-bars'); bars.textContent = '';
    names.forEach(function (n) {
      var party = partyOf(n);
      bars.appendChild(el('div', { class: 'bar-row' }, [
        el('div', { class: 'bar-name', title: n + (party ? ' (' + party + ')' : '') }, [n + ' ', party ? el('small', { text: party }) : null]),
        el('div', { class: 'bar-track' }, [el('div', { class: 'bar-fill', style: 'width:' + (h[n] / max * 100) + '%;background:' + colorOf(n) })]),
        el('div', { class: 'bar-val', text: pct(h[n]) })
      ]));
    });
  }

  function renderRanking(polls) {
    var latest = polls[0].date;
    $('avg-window').textContent = 'au ' + dShort(latest);
    var names = {};
    polls.forEach(function (p) { if (p.date > latest - WINDOW) p.hyps.forEach(function (h) { Object.keys(h).forEach(function (n) { names[n] = true; }); }); });
    var rows = Object.keys(names).map(function (n) {
      var now = windowAvg(polls, n, latest), before = windowAvg(polls, n, latest - WINDOW);
      return { name: n, avg: now.avg, n: now.n, prev: before.avg };
    }).filter(function (r) { return r.avg != null; }).sort(function (a, b) { return b.avg - a.avg; });

    var t = $('rank-table'); t.textContent = '';
    t.appendChild(el('thead', null, [el('tr', null, [
      el('th', { text: '#' }), el('th', { text: 'Candidat' }), el('th', { class: 'num', text: 'Moyenne' }),
      el('th', { class: 'num', text: 'Évolution' }), el('th', { class: 'num', text: 'Sondages' })
    ])]));
    var tb = el('tbody');
    rows.slice(0, 14).forEach(function (r, i) {
      var d = r.prev == null ? null : r.avg - r.prev;
      var dTxt = d == null ? 'nouveau' : (Math.abs(d) < 0.05 ? '=' : (d > 0 ? '+' : '−') + fmt(Math.abs(d)) + ' pt');
      tb.appendChild(el('tr', null, [
        el('td', { class: 'num', text: String(i + 1) }),
        el('td', null, [el('span', { class: 'key', style: 'background:' + colorOf(r.name) }), r.name + ' ', el('small', { class: 'muted', text: partyOf(r.name) })]),
        el('td', { class: 'num' }, [el('strong', { text: fmt(r.avg) + ' %' })]),
        el('td', { class: 'num' }, [el('span', { class: 'delta' + (d == null || Math.abs(d) < 0.05 ? '' : d > 0 ? ' up' : ' down'), text: dTxt })]),
        el('td', { class: 'num', text: String(r.n) })
      ]));
    });
    t.appendChild(tb);
    return rows;
  }

  // Ligne verticale qui suit la souris.
  var crosshair = {
    id: 'crosshair',
    afterDraw: function (chart) {
      var a = chart.tooltip && chart.tooltip.getActiveElements();
      if (!a || !a.length) return;
      var x = a[0].element.x, ctx = chart.ctx, area = chart.chartArea;
      ctx.save(); ctx.beginPath(); ctx.moveTo(x, area.top); ctx.lineTo(x, area.bottom);
      ctx.lineWidth = 1; ctx.strokeStyle = css('--axis'); ctx.stroke(); ctx.restore();
    }
  };

  function baseOptions(yMax, opts) {
    opts = opts || {};
    var ink = css('--text-secondary'), grid = css('--grid');
    return {
      responsive: true, maintainAspectRatio: false, animation: false, parsing: false, normalized: true,
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 4, right: 8 } },
      scales: {
        x: {
          type: 'linear', min: opts.xMin, max: opts.xMax,
          grid: { display: false }, border: { color: css('--axis') },
          ticks: { color: ink, maxTicksLimit: opts.compact ? 3 : 8, maxRotation: 0, callback: function (v) { return dMonth(v); } }
        },
        y: {
          min: opts.yMin || 0, max: yMax, grid: { color: grid }, border: { display: false },
          ticks: { color: ink, maxTicksLimit: opts.compact ? 3 : 7, callback: function (v) { return v + ' %'; } }
        }
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: !opts.noTooltip,
          backgroundColor: css('--surface-1'), titleColor: css('--text-primary'), bodyColor: css('--text-primary'),
          borderColor: css('--axis'), borderWidth: 1, padding: 10, boxWidth: 14, boxHeight: 3, usePointStyle: false,
          filter: function (item) { return !item.dataset._dots && item.parsed.y != null; },
          itemSort: function (a, b) { return b.parsed.y - a.parsed.y; },
          callbacks: {
            title: function (items) { return items.length ? dShort(items[0].parsed.x) : ''; },
            label: function (item) { return ' ' + fmt(item.parsed.y) + ' %  ' + item.dataset.label; },
            labelColor: function (item) { return { borderColor: item.dataset.borderColor, backgroundColor: item.dataset.borderColor }; }
          }
        }
      }
    };
  }

  function seriesFor(polls, name, grid) {
    var line = [], dots = [];
    var byDay = {};
    polls.forEach(function (p) { var v = pollValue(p, name); if (v != null) (byDay[p.date] = byDay[p.date] || []).push(v); });
    grid.forEach(function (t) {
      line.push({ x: t, y: windowAvg(polls, name, t).avg });
      dots.push({ x: t, y: byDay[t] ? mean(byDay[t]) : null });
    });
    return { line: line, dots: dots };
  }

  // Pointillés entre deux sondages espacés de plus de 45 jours (peu de données sur la période).
  function sparseDash(ctx) { return ctx.p1.parsed.x - ctx.p0.parsed.x > 45 * DAY ? [4, 4] : undefined; }

  function destroy(key) { if (state.charts[key]) { state.charts[key].destroy(); delete state.charts[key]; } }

  function renderTrend(polls, ranking) {
    var latest = polls[0].date, start = periodStart(latest);
    var grid = Array.from(new Set(polls.map(function (p) { return p.date; }))).filter(function (t) { return t >= start; }).sort(function (a, b) { return a - b; });
    var inPeriod = polls.filter(function (p) { return p.date >= start; });
    var candidates = Object.keys(state.slots).filter(function (n) { return inPeriod.some(function (p) { return pollValue(p, n) != null; }); });
    var order = ranking.map(function (r) { return r.name; });
    candidates.sort(function (a, b) { var ia = order.indexOf(a), ib = order.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib); });

    var legend = $('legend'); legend.textContent = '';
    candidates.forEach(function (n) {
      var b = el('button', { type: 'button', 'aria-pressed': String(!state.hidden[n]) }, [el('span', { class: 'key', style: 'background:' + colorOf(n) }), n]);
      b.onclick = function () { state.hidden[n] = !state.hidden[n]; renderTrend(filteredPolls(), ranking); };
      legend.appendChild(b);
    });

    var datasets = [], yMax = 10;
    candidates.filter(function (n) { return !state.hidden[n]; }).forEach(function (n) {
      var s = seriesFor(polls, n, grid), c = colorOf(n);
      s.dots.concat(s.line).forEach(function (pt) { if (pt.y != null) yMax = Math.max(yMax, pt.y); });
      datasets.push({ label: n, data: s.line, borderColor: c, backgroundColor: c, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 12, tension: 0.3, spanGaps: false, segment: { borderDash: sparseDash } });
      datasets.push({ label: n, _dots: true, data: s.dots, showLine: false, borderColor: c, backgroundColor: alpha(c, 0.35), pointRadius: 2.5, pointHoverRadius: 2.5, borderWidth: 0 });
    });
    destroy('trend');
    state.charts.trend = new Chart($('trend'), { type: 'line', data: { datasets: datasets }, options: baseOptions(Math.ceil(yMax / 5) * 5, { xMin: grid[0], xMax: grid[grid.length - 1] }), plugins: [crosshair] });
  }

  function renderMultiples(polls, ranking) {
    var latest = polls[0].date, start = periodStart(latest);
    var grid = Array.from(new Set(polls.map(function (p) { return p.date; }))).filter(function (t) { return t >= start; }).sort(function (a, b) { return a - b; });
    var inPeriod = polls.filter(function (p) { return p.date >= start; });
    var names = ranking.map(function (r) { return r.name; }).filter(function (n) {
      return inPeriod.filter(function (p) { return pollValue(p, n) != null; }).length >= 3;
    });
    var box = $('multiples'); box.textContent = '';
    Object.keys(state.charts).forEach(function (k) { if (k.indexOf('mini:') === 0) destroy(k); });
    var series = names.map(function (n) { return { n: n, s: seriesFor(polls, n, grid) }; });
    var yMax = 10;
    series.forEach(function (o) { o.s.dots.forEach(function (pt) { if (pt.y != null) yMax = Math.max(yMax, pt.y); }); });
    yMax = Math.ceil(yMax / 10) * 10;
    if (!series.length) { box.appendChild(el('p', { class: 'empty', text: 'Pas assez de sondages sur la période.' })); return; }

    series.forEach(function (o) {
      var r = ranking.filter(function (x) { return x.name === o.n; })[0];
      var d = r && r.prev != null ? r.avg - r.prev : null;
      var canvas = el('canvas');
      box.appendChild(el('div', { class: 'mini' }, [
        el('div', { class: 'mini-head' }, [
          el('div', { class: 'mini-name' }, [o.n + ' ', el('small', { text: partyOf(o.n) })]),
          el('div', null, [el('span', { class: 'mini-val', text: fmt(r && r.avg) + ' %' })])
        ]),
        el('div', { class: 'delta' + (d == null || Math.abs(d) < 0.05 ? '' : d > 0 ? ' up' : ' down'), text: d == null ? 'sur 30 jours' : (Math.abs(d) < 0.05 ? 'stable' : (d > 0 ? '+' : '−') + fmt(Math.abs(d)) + ' pt') + ' en 30 jours' }),
        el('div', { class: 'chart-wrap' }, [canvas])
      ]));
      var c = colorOf(o.n);
      var opts = baseOptions(yMax, { xMin: grid[0], xMax: grid[grid.length - 1], compact: true });
      state.charts['mini:' + o.n] = new Chart(canvas, {
        type: 'line', plugins: [crosshair], options: opts,
        data: { datasets: [
          { label: o.n, data: o.s.line, borderColor: c, borderWidth: 2, pointRadius: 0, pointHoverRadius: 3, tension: 0.3, segment: { borderDash: sparseDash } },
          { label: o.n, _dots: true, data: o.s.dots, showLine: false, backgroundColor: alpha(c, 0.35), pointRadius: 2, borderWidth: 0 }
        ] }
      });
    });
  }

  function renderDuels() {
    var duels = state.cache.data.duels.map(function (d) {
      return { label: d.label, a: d.a, b: d.b, polls: d.polls.filter(function (p) { return !state.excluded[p.institute]; }) };
    }).filter(function (d) { return d.polls.length; });
    var sel = $('duel'); sel.textContent = '';
    if (!duels.length) { destroy('duel'); $('duel-latest').textContent = 'Aucun duel testé avec ces filtres.'; $('duel-table').textContent = ''; return; }
    if (!state.duel || !duels.some(function (d) { return d.label === state.duel; })) state.duel = duels[0].label;
    duels.forEach(function (d) {
      var o = el('option', { value: d.label, text: d.label + ' (' + d.polls.length + ' sondage' + (d.polls.length > 1 ? 's' : '') + ')' });
      if (d.label === state.duel) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = function () { state.duel = sel.value; renderDuels(); };

    var d = duels.filter(function (x) { return x.label === state.duel; })[0];
    var last = d.polls[0];
    var ca = colorOf(d.a), cb = colorOf(d.b);
    if (ca === cb) { ca = css('--s1'); cb = css('--s2'); }
    var info = $('duel-latest'); info.textContent = 'Dernier : ';
    info.appendChild(el('span', { class: 'key', style: 'background:' + ca }));
    info.appendChild(el('strong', { text: d.a + ' ' + pct(last.values[d.a]) }));
    info.appendChild(document.createTextNode('  –  '));
    info.appendChild(el('span', { class: 'key', style: 'background:' + cb }));
    info.appendChild(el('strong', { text: d.b + ' ' + pct(last.values[d.b]) }));
    info.appendChild(document.createTextNode(' (' + last.institute + ', ' + dShort(last.date) + ')'));

    var start = periodStart(state.cache.data.round1[0] ? state.cache.data.round1[0].date : Date.now());
    var pts = d.polls.filter(function (p) { return p.date >= start; });
    if (pts.length < 2) pts = d.polls.slice(0, 12);
    var byDay = {};
    pts.forEach(function (p) { (byDay[p.date] = byDay[p.date] || []).push(p); });
    var days = Object.keys(byDay).map(Number).sort(function (a, b) { return a - b; });
    var mk = function (name, color) {
      return { label: name, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 3, pointHoverRadius: 5, tension: 0,
        data: days.map(function (t) { return { x: t, y: mean(byDay[t].map(function (p) { return p.values[name]; })) }; }) };
    };
    var ys = []; pts.forEach(function (p) { ys.push(p.values[d.a], p.values[d.b]); });
    var lo = Math.max(0, Math.floor((Math.min.apply(null, ys) - 5) / 5) * 5), hi = Math.min(100, Math.ceil((Math.max.apply(null, ys) + 5) / 5) * 5);
    var opts = baseOptions(hi, { yMin: lo, xMin: days[0], xMax: days[days.length - 1] });
    if (days.length === 1) { opts.scales.x.min = days[0] - 15 * DAY; opts.scales.x.max = days[0] + 15 * DAY; }
    var fifty = { id: 'fifty', beforeDatasetsDraw: function (chart) {
      var y = chart.scales.y.getPixelForValue(50), ctx = chart.ctx, a = chart.chartArea;
      if (y < a.top || y > a.bottom) return;
      ctx.save(); ctx.setLineDash([4, 4]); ctx.strokeStyle = css('--axis'); ctx.beginPath(); ctx.moveTo(a.left, y); ctx.lineTo(a.right, y); ctx.stroke(); ctx.restore();
    } };
    destroy('duel');
    state.charts.duel = new Chart($('duel-chart'), { type: 'line', data: { datasets: [mk(d.a, ca), mk(d.b, cb)] }, options: opts, plugins: [crosshair, fifty] });

    var t = $('duel-table'); t.textContent = '';
    t.appendChild(el('thead', null, [el('tr', null, [el('th', { text: 'Duel' }), el('th', { class: 'num', text: 'Dernier résultat' }), el('th', { text: 'Institut' }), el('th', { class: 'num', text: 'Date' })])]));
    var tb = el('tbody');
    duels.slice(0, 12).forEach(function (x) {
      var p = x.polls[0], va = p.values[x.a], vb = p.values[x.b];
      var lead = va >= vb ? x.a : x.b;
      tb.appendChild(el('tr', null, [
        el('td', { text: x.label }),
        el('td', { class: 'num' }, [el('strong', { text: lead + ' ' + pct(Math.max(va, vb)) }), ' – ' + pct(Math.min(va, vb))]),
        el('td', { text: p.institute }),
        el('td', { class: 'num', text: dShort(p.date) })
      ]));
    });
    t.appendChild(tb);
  }

  function renderPollTable(polls, ranking) {
    var latest = polls[0].date, start = periodStart(latest);
    var cols = ranking.slice(0, 8).map(function (r) { return r.name; });
    var t = $('poll-table'); t.textContent = '';
    t.appendChild(el('thead', null, [el('tr', null, [el('th', { text: 'Fin de terrain' }), el('th', { text: 'Institut' }), el('th', { class: 'num', text: 'Échantillon' })]
      .concat(cols.map(function (n) { return el('th', { class: 'num', text: n }); }))
      .concat([el('th', { class: 'num', text: 'Hyp.' }), el('th', { text: 'Source' })]))]));
    var tb = el('tbody');
    polls.filter(function (p) { return p.date >= start; }).forEach(function (p) {
      var h = p.hyps[0];
      tb.appendChild(el('tr', null, [
        el('td', { class: 'num', text: dShort(p.date) }),
        el('td', { title: p.sponsor ? 'pour ' + p.sponsor : '' , text: p.institute }),
        el('td', { class: 'num', text: p.sample ? p.sample.toLocaleString('fr-FR') : '—' })
      ].concat(cols.map(function (n) { return el('td', { class: 'num', text: h[n] == null ? '—' : fmt(h[n], h[n] % 1 ? 1 : 0) }); }))
       .concat([el('td', { class: 'num', text: String(p.hyps.length) }), el('td', null, [p.url ? el('a', { href: p.url, target: '_blank', rel: 'noopener', text: 'Notice' }) : null])])));
    });
    t.appendChild(tb);
  }

  // ---------- démarrage ----------
  document.querySelectorAll('#period button').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('#period button').forEach(function (x) { x.classList.toggle('on', x === b); });
      state.days = +b.dataset.days; render();
    };
  });
  $('refresh').onclick = function () { refresh(true); };
  document.addEventListener('click', function (e) { var dd = $('inst-filter'); if (dd.open && !dd.contains(e.target)) dd.open = false; });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && (!state.cache || Date.now() - state.cache.checkedAt > REFRESH_MS)) refresh(false);
  });

  if (typeof Chart === 'undefined') { setStatus('Graphiques indisponibles : vérifiez la connexion Internet.', true); return; }
  Chart.defaults.font.family = 'system-ui, -apple-system, "Segoe UI", sans-serif';

  state.cache = load();
  if (state.cache) { render(); setStatus(statusText()); $('main').classList.remove('loading'); }
  refresh(false);
  setInterval(function () { refresh(false); }, REFRESH_MS);
})();
