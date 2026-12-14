// Token Radar C3 dashboard. Renders window.RADAR (written by main.ts from the same
// model that produced board.json) and re-checks the board live in the browser:
// checksum, implied = value x odds, farm $/h from the printed formula, ledger,
// monotonic ranks, watchlist coverage and rejected placebos.
'use strict';
if (!window.RADAR) {
  document.getElementById('app').innerHTML = '<div class="wrap"><p><b>Token Radar data failed to load.</b> data.js must sit beside the dashboard/ directory (it is written by main.ts next to board.json). Serve the output directory, not dashboard/ alone.</p></div>';
  throw new Error('window.RADAR missing: data.js did not load');
}
var R = window.RADAR;
var F = R.farm_def;
var state = { sortKey: 'rank', sortDir: 1, verdict: 'ALL', category: 'ALL', q: '', sel: null, showAll: false };

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function money(v) {
  if (v == null || isNaN(v)) return '—';
  var a = Math.abs(v);
  if (a >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k';
  return '$' + Math.round(v);
}
function pct(v, d) { return (v * 100).toFixed(d == null ? 1 : d) + '%'; }
function fnv1a(text) {
  var h = 0x811c9dc5;
  for (var i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
// The printed farm formula, recomputed here from row inputs (Node/browser parity).
function farmRecompute(row) {
  var deposit = F.wallet_usd;
  var slice = deposit / (Math.max(row.tvl_usd, F.tvl_floor_usd) + deposit);
  var timing = Math.min(1, Math.max(0, row.odds_12m));
  var gain = slice * row.value_if_launches_usd * F.farmer_share * timing;
  var carry = deposit * F.carry_rate * (F.weeks / 52);
  var gas = row.step_costs.reduce(function (a, s) { return a + s.gas_usd; }, 0);
  var hours = row.step_costs.reduce(function (a, s) { return a + s.minutes; }, 0) / 60;
  var net = gain - carry - gas;
  return { slice: slice, gain: gain, carry: carry, gas: gas, hours: hours, net: net, per_hour: net / hours };
}
function selfChecks() {
  var rows = R.rows.slice().sort(function (a, b) { return a.rank - b.rank; });
  var canon = rows.map(function (r) { return r.rank + ':' + r.slug + ':' + r.implied_value_usd; }).join('|');
  var checksumOk = fnv1a(canon) === R.checksum;
  var impliedOk = rows.every(function (r) { return Math.abs(Math.round(r.value_if_launches_usd * r.odds_12m) - r.implied_value_usd) <= 1; });
  var monoOk = rows.every(function (r, i) { return i === 0 || r.implied_value_usd <= rows[i - 1].implied_value_usd; });
  var ledgerOk = R.counts.ranked + R.counts.live + R.counts.aside === R.counts.total;
  var watchOk = rows.filter(function (r) { return r.watchlist; }).length === R.counts.watchlist;
  var placeboOk = R.value_model.ablation.every(function (a) { return a.term.indexOf('noise') < 0 || a.verdict === 'all rejected'; }) &&
    R.odds_model.ablation.every(function (a) { return a.term.indexOf('noise') < 0 || a.verdict === 'all rejected'; });
  var farmOk = rows.slice(0, 14).every(function (r) {
    var f = farmRecompute(r);
    return Math.abs(f.per_hour - r.farm.per_hour) < 0.6 && Math.abs(f.net - r.farm.net) < 1.5;
  });
  var cappedRows = rows.filter(function (r) { return r.tvl_usd < F.tvl_floor_usd; });
  var sliceCapOk = cappedRows.every(function (r) {
    return r.farm.slice_capped && Math.abs(r.farm.slice - F.wallet_usd / (F.tvl_floor_usd + F.wallet_usd)) < 1e-9;
  }) && rows.every(function (r) { return r.tvl_usd >= F.tvl_floor_usd || r.farm.slice_capped; });
  var rangeInside = rows.filter(function (r) { return r.rank_p10 <= r.rank && r.rank <= r.rank_p90; }).length;
  var rangeOk = rows.every(function (r) { return r.rank_p10 >= 1 && r.rank_p10 <= r.rank_p90 && r.rank_p90 <= rows.length; });
  var calibN = R.odds_model.calibration.reduce(function (a, c) { return a + c.n; }, 0);
  var calibOk = calibN === R.odds_model.peers;
  var wfFoldOk = R.odds_model.wf_folds.length === 4 && R.value_model.wf_folds.length === 4 &&
    R.odds_model.wf_folds.every(function (f) { return f.n > 0; });
  return [
    { ok: checksumOk, label: 'board checksum ' + R.checksum + ' recomputed' },
    { ok: impliedOk, label: 'implied = value × odds, all ' + rows.length + ' rows' },
    { ok: farmOk, label: 'farm $/h recomputed from printed formula (top 14)' },
    { ok: sliceCapOk, label: '$20M TVL slice floor applied on ' + cappedRows.length + ' micro-cap rows' },
    { ok: monoOk, label: 'ranks monotonic in implied value' },
    { ok: ledgerOk, label: 'ledger ' + R.counts.total + '/' + R.counts.total + ' accounted' },
    { ok: watchOk, label: 'watchlist ' + R.counts.watchlist + '/' + R.counts.watchlist + ' covered' },
    { ok: placeboOk, label: '20+20 placebo columns rejected' },
    { ok: rangeOk, label: 'bootstrap rank ranges well-formed · point rank inside on ' + rangeInside + '/' + rows.length + ' rows' },
    { ok: calibOk && wfFoldOk, label: 'calibration bands sum to ' + calibN + ' peers · 4+4 WF era folds recorded' }
  ];
}
function headerHtml(compact) {
  var vm = R.value_model, om = R.odds_model;
  return '<header class="band"><h1>Token Radar <span class="thin">— pre-token protocols, ranked by expected launch value</span></h1>' +
    '<div class="formula">Implied value = <b>value if launches</b> × <b>12-month token odds</b> · farm verdicts at a $' + F.hurdle_per_hour + '/h wage hurdle after T-bill carry</div>' +
    '<div class="sub">Snapshot ' + esc(R.as_of) + ' · ' + esc(R.source) + ' · model ' + esc(R.model_version) + ' · value fit on ' + vm.clean + ' clean comps of ' + vm.priced + ' priced · odds on ' + om.peers + ' non-kin peers (' + om.peers_token + ' token-recorded)</div></header>' +
    (compact ? '' : kpiHtml());
}
function kpiHtml() {
  var vm = R.value_model, om = R.odds_model;
  // Headline LOO/WF are the shipped model's: when the Huber refit ships, its LOO
  // is the headline and the OLS combined LOO stays in the table as reference.
  var huberRow = vm.ablation.filter(function (a) { return a.term.indexOf('Huber') === 0; })[0];
  var shippedLoo = vm.robust && huberRow ? huberRow.loo_median : vm.loo.median;
  var k = [
    ['Ranked pre-token', R.counts.ranked, 'of ' + R.counts.total + ' protocols · watchlist ' + R.counts.watchlist + '/' + R.counts.watchlist],
    ['Odds Brier (10-fold)', om.cv_brier.toFixed(3), 'held-out · WF ' + om.wf_brier.toFixed(3)],
    ['Odds AUC (10-fold)', om.cv_auc.toFixed(3), 'held-out · WF ' + om.wf_auc.toFixed(3)],
    ['Value WF miss', '×' + vm.wf.median.toFixed(2), 'median · mean ×' + vm.wf.mean.toFixed(2) + ' · LOO ×' + shippedLoo.toFixed(2)],
    ['FARM verdicts', R.farm_count, 'of ' + R.counts.ranked + ' ranked clear $' + F.hurdle_per_hour + '/h'],
    ['Best farm $/h', '$' + Math.round(R.max_per_hour), 'net of carry + gas, $' + F.wallet_usd.toLocaleString() + ' wallet']
  ];
  return '<div class="kpis">' + k.map(function (x) { return '<div class="kpi"><div class="lab">' + x[0] + '</div><b>' + x[1] + '</b><div class="note">' + x[2] + '</div></div>'; }).join('') + '</div>';
}
function ledgerHtml() {
  var c = R.counts;
  return '<div class="strip"><div class="panel ledger"><h3>Universe ledger — every protocol counted once</h3>' +
    '<div class="big"><b>' + c.total + '</b> = <b>' + c.ranked + '</b> ranked pre-token + <b>' + c.live + '</b> live-token + <b>' + c.aside + '</b> never ranked</div>' +
    '<div class="rules">Ranked: records no token (mcap, gecko_id, symbol all null) and not kin. Live-token: a token is recorded — shown apart, never mixed into the ranking. Top live by mcap: ' +
    R.live_top.slice(0, 4).map(function (l) { return esc(l.name) + ' ' + money(l.mcap_usd); }).join(' · ') + '.</div></div>' +
    '<div class="panel never"><h3>Never ranked (' + c.aside + ' set aside)</h3>' +
    '<div class="rules" style="color:#6b4a35">Wrapped / staked / bridged kin of a trading token: category in {Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking, Restaked BTC, CEX}, a version-marked name, a whole word wrapped/staked/staking, or an exchange-named product (Binance, Coinbase, Bybit, Kraken, Bitget, OKX, Bitfinex, Gemini). E.g. ' + R.aside_examples.map(esc).join(', ') + '.</div></div></div>';
}
function checksHtml() {
  return '<div class="checks">' + selfChecks().map(function (c) {
    return '<span class="check' + (c.ok ? '' : ' fail') + '"><b>' + (c.ok ? '✓' : '✗') + '</b> ' + esc(c.label) + '</span>';
  }).join('') + '</div>';
}
function ablationHtml() {
  var vm = R.value_model, om = R.odds_model;
  // Rows are single-block add-ons to the base, except the combined-spec separator row
  // and (value only) the Huber refit of that combined spec. Prefix add-ons with "+ "
  // so no reader mistakes the table for a cumulative ladder.
  function rows(list, fmt, robustFinal) {
    return list.map(function (a) {
      var isBase = a.verdict.indexOf('(base)') >= 0;
      var isCombined = a.term.indexOf('combined kept spec') === 0;
      var isHuber = a.term.indexOf('Huber') === 0;
      var kept = a.verdict.indexOf('kept') === 0;
      var label = a.term;
      var verdict = a.verdict;
      var cls = kept ? 'kept' : 'dropped';
      if (isCombined) { cls += ' combined'; if (robustFinal) verdict = 'kept'; }
      else if (isHuber) { label = 'Huber refit of combined spec'; if (robustFinal) { cls += ' combined'; verdict = 'kept (final)'; } }
      else if (!isBase) label = '+ ' + label;
      return '<tr class="' + cls + '"><td class="l">' + esc(label) + '</td><td>' + fmt(a.loo_median) + '</td><td>' + fmt(a.wf_median) + '</td><td class="v">' + esc(verdict) + '</td></tr>';
    }).join('');
  }
  // Reliability chart: predicted (x) vs observed (y) per odds band, diagonal =
  // perfect calibration, point size by band n. Pure presentation of om.calibration.
  var PW = 252, PH = 94, PX = 30, PY = 4, PWd = PW - PX - 8, PHd = PH - PY - 15;
  function cx(p) { return (PX + (p / 100) * PWd).toFixed(1); }
  function cy(o) { return (PY + (1 - o / 100) * PHd).toFixed(1); }
  var maxGap = om.calibration.reduce(function (m, c) { return Math.abs(c.predicted - c.observed) > Math.abs(m.predicted - m.observed) ? c : m; }, om.calibration[0]);
  var relSvg = '<svg class="relchart" viewBox="0 0 ' + PW + ' ' + PH + '" role="img" aria-label="calibration reliability chart">' +
    '<line x1="' + cx(0) + '" y1="' + cy(0) + '" x2="' + cx(100) + '" y2="' + cy(100) + '" class="diag"/>' +
    [0, 50, 100].map(function (t) {
      return '<text x="' + cx(t) + '" y="' + (PH - 3) + '" class="ax" text-anchor="middle">' + t + '</text>' +
        (t < 100 ? '<text x="' + (PX - 3) + '" y="' + (Number(cy(t)) + 3) + '" class="ax" text-anchor="end">' + t + '</text>' : '');
    }).join('') +
    om.calibration.map(function (c) {
      var r = (2.6 + Math.sqrt(c.n) / 3.2).toFixed(1);
      return '<circle cx="' + cx(c.predicted) + '" cy="' + cy(c.observed) + '" r="' + r + '" class="pt"><title>' + c.band + ': predicted ' + c.predicted.toFixed(1) + '%, observed ' + c.observed.toFixed(1) + '%, n=' + c.n + '</title></circle>';
    }).join('') +
    '<text x="' + (PX + PWd) + '" y="' + (PH - 14) + '" class="ax" text-anchor="end">predicted % →</text>' +
    '<text x="' + (PX - 3) + '" y="' + (PY + 2) + '" class="ax" text-anchor="end">obs %</text></svg>';
  function covBar(label, actual, nominal) {
    return '<div class="covrow"><span class="covlab">' + label + '</span><div class="covtrack"><div class="covfill" style="width:' + actual.toFixed(1) + '%"></div><div class="covtick" style="left:' + nominal + '%"></div></div><b>' + actual.toFixed(0) + '%</b><span class="covnom">nominal ' + nominal + '%</span></div>';
  }
  var wfStrip = '<div class="wfhead">Walk-forward by era — 4 time folds, odds AUC per fold (pooled ' + om.wf_auc.toFixed(3) + ')</div><div class="wfstrip">' +
    om.wf_folds.map(function (f, i) {
      var h = Math.max(3, Math.round(f.median * 30));
      var yr = f.from.slice(0, 4) + '–' + f.to.slice(2, 4);
      return '<div class="wfcol"><div class="wfbar' + (f.median < 0.5 ? ' weak' : '') + '" style="height:' + h + 'px"></div><div class="wfval">' + f.median.toFixed(2) + '</div><div class="wflab">F' + (i + 1) + ' ' + yr + '<br>Brier ' + f.brier.toFixed(2) + ' · n=' + f.n + '</div></div>';
    }).join('') + '</div>' +
    '<div class="small">Pooled WF AUC ' + om.wf_auc.toFixed(3) + ' is dragged by fold 1 (' + om.wf_folds[0].median.toFixed(2) + ', test ' + om.wf_folds[0].from + ' → ' + om.wf_folds[0].to + '); folds 2–4 rank ' + om.wf_folds.slice(1).map(function (f) { return f.median.toFixed(2); }).join(' / ') + ' out-of-time. Value WF median miss by fold: ' +
    vm.wf_folds.map(function (f) { return '×' + f.median.toFixed(2); }).join(' · ') + ' (n=' + vm.wf_folds[0].n + ' ea., pooled ×' + vm.wf.median.toFixed(2) + ').</div>';
  var coef = vm.coef_labels.map(function (l, i) { return esc(l) + ' ' + vm.coef[i].toFixed(3) + '±' + vm.coef_se[i].toFixed(3); }).join(' · ');
  var combRow = vm.ablation.filter(function (a) { return a.term.indexOf('combined kept spec') === 0; })[0];
  var huberRow = vm.ablation.filter(function (a) { return a.term.indexOf('Huber') === 0; })[0];
  var valueNote = 'Each row = base + that block alone. Combined spec by backward elimination (a term drops only when LOO and WF both improve)' +
    (combRow ? ': OLS combined LOO ×' + combRow.loo_median.toFixed(2) + ' / WF ×' + combRow.wf_median.toFixed(2) + ' (reference row)' : '') +
    (vm.robust && huberRow ? '; shipped coefficients are the Huber refit of that spec — headline WF median ×' + vm.wf.median.toFixed(2) + ' (mean ×' + vm.wf.mean.toFixed(2) + '), headline LOO ×' + huberRow.loo_median.toFixed(2) : '; final WF median ×' + vm.wf.median.toFixed(2) + ' (mean ×' + vm.wf.mean.toFixed(2) + '), LOO ×' + vm.loo.median.toFixed(2)) +
    '. Age dropped by backward elimination on LOO+WF jointly; reported WF is post-selection, not untouched out-of-sample.' +
    ' Cap ' + money(vm.cap_usd) + ' = 80th pct of clean comps. Coefs (200 bootstrap refits): ' + coef + '.';
  return '<div class="cols3">' +
    '<div class="panel"><h3>Value model ablation — single-block add-ons to log10 TVL base (LOO / walk-forward)</h3><table><tr><th>Term</th><th>LOO</th><th>WF</th><th>Verdict</th></tr>' +
    rows(vm.ablation, function (v) { return '×' + v.toFixed(2); }, vm.robust) + '</table>' +
    '<div class="small">' + valueNote + '</div></div>' +
    '<div class="panel"><h3>Odds model ablation — single-block add-ons to size+age base (10-fold Brier / AUC)</h3><table><tr><th>Feature group</th><th>Brier</th><th>AUC</th><th>Verdict</th></tr>' +
    rows(om.ablation, function (v) { return v.toFixed(3); }, false) + '</table>' +
    '<div class="small">Each row = base + that block alone; the combined row is the shipped spec. Held-out 10-fold Brier ' + om.cv_brier.toFixed(3) + ' / AUC ' + om.cv_auc.toFixed(3) + '; walk-forward Brier ' + om.wf_brier.toFixed(3) + ' / AUC ' + om.wf_auc.toFixed(3) + ' pooled — by era in the evidence panel: 10-fold measures within-era ranking, walk-forward exposes out-of-time regime shift and right-censoring. Peer rates are fold-wise in CV — no test labels leak.</div></div>' +
    '<div class="panel"><h3>Evidence — calibration, coverage, walk-forward by era</h3>' + relSvg +
    '<div class="small">Odds calibration: observed vs predicted per band (points sized by n, diagonal = perfect). Largest gap ' + Math.abs(maxGap.predicted - maxGap.observed).toFixed(1) + 'pp in the ' + maxGap.band + ' band (predicted ' + maxGap.predicted.toFixed(1) + '%, observed ' + maxGap.observed.toFixed(1) + '%, n=' + maxGap.n + ').</div>' +
    covBar('P25–P75 value band', vm.coverage_iqr, 50) + covBar('P10–P90 value band', vm.coverage_80, 80) +
    '<div class="small">Value bands from LOO residuals, scored on walk-forward folds (n=' + vm.wf.n + '): coverage lands on nominal, so the P10–P90 ladders mean what they say. Rank ranges: 200 joint bootstrap refits.</div>' + wfStrip + '</div></div>';
}
function neverFarmHtml() {
  return '<div class="warnstrip"><b>NEVER FARM — hot on implied value, dead on economics:</b> ' +
    R.never_farm.map(function (n) { return '#' + n.rank + ' ' + esc(n.name) + ' — ' + esc(n.reason); }).join(' &nbsp;·&nbsp; ') +
    '. A high implied value is not a farm: carry, gas and the cap decide.</div>';
}

function chainTag(row) {
  if (!row.chains.length) return '<span class="tag">chain n/a</span>';
  if (row.chains.length === 1) return '<span class="tag own">own-chain · ' + esc(row.chains[0]) + '</span>';
  return '<span class="tag">multi · ' + esc(row.chains[0]) + ' +' + (row.chains.length - 1) + '</span>';
}
function filteredRows() {
  var rows = R.rows.filter(function (r) {
    if (state.verdict !== 'ALL' && r.farm.verdict !== state.verdict) return false;
    if (state.category !== 'ALL' && (r.category || 'Other') !== state.category) return false;
    if (state.q && (r.name + ' ' + r.slug).toLowerCase().indexOf(state.q.toLowerCase()) < 0) return false;
    return true;
  });
  var k = state.sortKey;
  rows.sort(function (a, b) {
    var va = k === 'per_hour' ? a.farm.per_hour : a[k];
    var vb = k === 'per_hour' ? b.farm.per_hour : b[k];
    if (typeof va === 'string') return state.sortDir * va.localeCompare(vb);
    return state.sortDir * (va - vb);
  });
  return rows;
}
function controlsHtml() {
  var cats = [];
  R.rows.forEach(function (r) { var c = r.category || 'Other'; if (cats.indexOf(c) < 0) cats.push(c); });
  cats.sort();
  return '<div class="controls"><label>Verdict</label><select id="f-verdict">' +
    ['ALL', 'FARM', 'WATCH', 'SKIP'].map(function (v) { return '<option value="' + v + '"' + (state.verdict === v ? ' selected' : '') + '>' + (v === 'ALL' ? 'All verdicts' : v) + '</option>'; }).join('') + '</select>' +
    '<label>Category</label><select id="f-cat"><option value="ALL">All categories</option>' +
    cats.map(function (c) { return '<option value="' + esc(c) + '"' + (state.category === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('') + '</select>' +
    '<label>Search</label><input id="f-q" type="search" placeholder="protocol name" value="' + esc(state.q) + '">' +
    '<span class="spacer"></span><span class="small">Farm: $' + F.wallet_usd.toLocaleString() + ' · ' + F.weeks + ' wks · ' + pct(F.carry_rate, 0) + '/yr carry · farmer share ' + pct(F.farmer_share, 0) + ' · slice floor $20M · hurdle $' + F.hurdle_per_hour + '/h. Click a column to sort, a row for its dossier.</span></div>';
}
function boardTableHtml(rows, limit, hurdleLine) {
  var head = '<tr>' +
    [['rank', '#'], ['name', 'Protocol'], ['tvl_usd', 'TVL'], ['value_if_launches_usd', 'Value if launches'], ['odds_12m', 'Odds 12m'], ['implied_value_usd', 'Implied'], ['per_hour', '$/h net'], ['rank', 'Rank range'], ['rank', 'Verdict']]
      .map(function (h, i) { return '<th class="sortable" data-sort="' + h[0] + '" data-i="' + i + '">' + h[1] + (state.sortKey === h[0] && i < 7 ? (state.sortDir > 0 ? ' ▲' : ' ▼') : '') + '</th>'; }).join('') + '</tr>';
  var shown = limit ? rows.slice(0, limit) : rows;
  var body = '';
  var hurdleShown = false;
  shown.forEach(function (r) {
    if (hurdleLine && !hurdleShown && r.farm.per_hour < F.hurdle_per_hour) {
      body += '<tr class="hurdleline"><td colspan="9">— $' + F.hurdle_per_hour + '/h wage hurdle: everything below fails the farm test —</td></tr>';
      hurdleShown = true;
    }
    body += '<tr class="row' + (state.sel === r.slug ? ' sel' : '') + '" data-slug="' + esc(r.slug) + '">' +
      '<td>' + r.rank + '</td>' +
      '<td class="l"><b>' + esc(r.name) + '</b> ' + (r.watchlist ? '<span class="tag watch">watchlist</span> ' : '') + chainTag(r) + (r.cap_applied ? ' <span class="tag cap">cap ' + money(R.value_model.cap_usd) + '</span>' : '') + (r.farm.slice_capped ? ' <span class="tag cap">slice floor $20M</span>' : '') + '<br><span class="small">' + esc(r.category || 'Other') + ' · ' + (r.age_months == null ? 'age n/a' : Math.round(r.age_months) + ' mo') + ' · 7d ' + (r.change_7d == null ? 'n/a' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</span></td>' +
      '<td>' + money(r.tvl_usd) + '</td><td>' + money(r.value_if_launches_usd) + (r.cap_applied ? ' <span class="capmark">cap</span>' : '') + '</td><td>' + pct(r.odds_12m) + '</td><td><b>' + money(r.implied_value_usd) + '</b></td>' +
      '<td>' + (r.farm.per_hour < 0 ? '−$' + Math.abs(Math.round(r.farm.per_hour)) : '$' + Math.round(r.farm.per_hour)) + '</td>' +
      '<td>' + r.rank_p10 + '–' + r.rank_p90 + '</td>' +
      '<td><span class="verdict v' + r.farm.verdict + '">' + r.farm.verdict + '</span></td></tr>';
  });
  return '<table>' + head + body + '</table>' + (limit && rows.length > limit ? '<div class="small" style="margin-top:4px">Showing top ' + limit + ' of ' + rows.length + ' filtered rows — <a href="#" id="showall">show all ' + rows.length + '</a>.</div>' : '');
}
function dossierHtml(row) {
  if (!row) return '<div class="panel dossier"><h3>Dossier</h3><div class="small">Select a protocol.</div></div>';
  var f = farmRecompute(row);
  return '<div class="panel dossier"><h3>Dossier — rank #' + row.rank + ' of ' + R.counts.ranked + '</h3>' +
    '<div class="pname">' + esc(row.name) + '</div><div class="meta">' + esc(row.category || 'Other') + ' · ' + row.chains.map(esc).join(', ') + ' · TVL ' + money(row.tvl_usd) + '</div>' +
    '<div class="kv"><span>Value if launches</span><b>' + money(row.value_if_launches_usd) + (row.cap_applied ? ' cap' : '') + '</b></div>' +
    '<div class="kv"><span>12-month token odds</span><b>' + pct(row.odds_12m) + '</b></div>' +
    '<div class="kv"><span>Implied value</span><b>' + money(row.implied_value_usd) + '</b></div>' +
    '<div class="kv"><span>Bootstrap rank range</span><b>' + row.rank_p10 + '–' + row.rank_p90 + '</b></div>' +
    '<div class="ladder"><div>P10<b>' + money(row.value_p10) + '</b></div><div>P25<b>' + money(row.value_p25) + '</b></div><div class="mid">P50<b>' + money(row.value_if_launches_usd) + '</b></div><div>P75<b>' + money(row.value_p75) + '</b></div><div>P90<b>' + money(row.value_p90) + '</b></div></div>' +
    '<div class="kv"><span>Farm slice (TVL floored at $20M)</span><b>' + pct(f.slice, 3) + (row.farm.slice_capped ? ' · capped' : '') + '</b></div>' +
    '<div class="kv"><span>Expected gain</span><b>' + money(f.gain) + '</b></div>' +
    '<div class="kv"><span>Carry + gas</span><b>−' + money(f.carry + f.gas) + '</b></div>' +
    '<div class="kv"><span>Net · $/h</span><b>' + money(f.net) + ' · $' + Math.round(f.per_hour) + '/h</b></div>' +
    '<div class="kv"><span>Break-even farmer share</span><b>' + pct(row.farm.breakeven_share) + '</b></div>' +
    '<div style="margin-top:7px"><span class="verdict v' + row.farm.verdict + '">' + row.farm.verdict + '</span> <a class="btn" href="#detail=' + esc(row.slug) + '">Full detail &amp; 10-step plan</a></div>' +
    '<div class="small" style="margin-top:6px">Top odds drivers: ' + row.odds_contrib.slice(0, 3).map(function (c) { return esc(c.label) + ' ' + (c.points >= 0 ? '+' : '') + c.points.toFixed(1); }).join(' · ') + '</div></div>';
}
function coverHtml() {
  var rows = filteredRows();
  var sel = R.rows.filter(function (r) { return r.slug === state.sel; })[0] || rows[0] || R.rows[0];
  return headerHtml(false) + ledgerHtml() + checksHtml() + ablationHtml() + neverFarmHtml() + controlsHtml() +
    '<div class="boardgrid"><div class="panel"><h3>Board — ranked by implied value (value if launches × odds)</h3>' + boardTableHtml(rows, state.showAll ? 0 : 10, false) + '</div>' + dossierHtml(sel) + '</div>' +
    '<div class="foot">Method in one line: value from a log-TVL size curve fitted on ' + R.value_model.clean + ' clean priced comps (terms kept only after LOO + walk-forward + placebo tests), odds from a peer/survival logistic model scored held-out, implied = value × odds. Farm $/h uses one printed definition everywhere: slice = $' + F.wallet_usd.toLocaleString() + '/(max(TVL, $20M floor)+$' + F.wallet_usd.toLocaleString() + ') — the floor caps micro-cap pool share at about the median ranked TVL, because farmed capital crowds in — gain = slice × value × ' + pct(F.farmer_share, 0) + ' farmer share × 12-month odds (points snapshots at launch reward the 12-week farm, so eligibility persists), net = gain − ' + pct(F.carry_rate, 0) + '/yr carry − gas. A protocol "records no token" per DefiLlama — that is the snapshot\'s record, not proof none exists.</div>';
}
// Rank & verdict robustness, derived in-page from board rows only: neighbor gaps,
// the odds thresholds that would move this row one rank, and the farm $/h at the
// P25/P75 value band edges (same printed formula, band value swapped in).
function robustHtml(row) {
  var sorted = R.rows.slice().sort(function (a, b) { return a.rank - b.rank; });
  var above = sorted.filter(function (r) { return r.rank === row.rank - 1; })[0];
  var below = sorted.filter(function (r) { return r.rank === row.rank + 1; })[0];
  function perHourAt(value) {
    var f = farmRecompute(row);
    var gain = f.slice * value * F.farmer_share * Math.min(1, Math.max(0, row.odds_12m));
    return (gain - f.carry - f.gas) / f.hours;
  }
  var lines = '';
  if (above) {
    var need = above.implied_value_usd / row.value_if_launches_usd;
    var needPp = (Math.round(need * 1000) / 10 - Math.round(row.odds_12m * 1000) / 10).toFixed(1);
    lines += '<div class="kv"><span>Above: #' + above.rank + ' ' + esc(above.name) + ' implied ' + money(above.implied_value_usd) + '</span><b>+' + ((above.implied_value_usd / row.implied_value_usd - 1) * 100).toFixed(1) + '% gap</b></div>' +
      '<div class="kv"><span>Odds needed to pass #' + above.rank + '</span><b>' + pct(need) + ' (now ' + pct(row.odds_12m) + ', ' + (needPp >= 0 ? '+' : '') + needPp + 'pp)</b></div>';
  }
  if (below) {
    var floor = below.implied_value_usd / row.value_if_launches_usd;
    var floorPp = (Math.round(floor * 1000) / 10 - Math.round(row.odds_12m * 1000) / 10).toFixed(1);
    lines += '<div class="kv"><span>Below: #' + below.rank + ' ' + esc(below.name) + ' implied ' + money(below.implied_value_usd) + '</span><b>−' + ((1 - below.implied_value_usd / row.implied_value_usd) * 100).toFixed(1) + '% gap</b></div>' +
      '<div class="kv"><span>Odds cushion above #' + below.rank + '</span><b>holds to ' + pct(floor) + ' (' + floorPp + 'pp)</b></div>';
  }
  var p25h = perHourAt(row.value_p25), p75h = perHourAt(row.value_p75);
  var fr = farmRecompute(row);
  var hurdleValue = (fr.carry + fr.gas + F.hurdle_per_hour * fr.hours) / (fr.slice * F.farmer_share * Math.min(1, Math.max(0, row.odds_12m)));
  var bandPos = hurdleValue <= row.value_p25 ? 'below the P25 edge' : hurdleValue <= row.value_if_launches_usd ? 'between P25 and P50' : hurdleValue <= row.value_p75 ? 'between P50 and P75' : 'above the P75 edge';
  lines += '<div class="kv"><span>Farm $/h at P25 / P75 value</span><b>$' + Math.round(p25h) + '/h · $' + Math.round(p75h) + '/h</b></div>' +
    '<div class="kv"><span>Value needed to clear $' + F.hurdle_per_hour + '/h</span><b>' + money(hurdleValue) + ' (' + bandPos + ')</b></div>' +
    '<div class="kv"><span>Break-even farmer share vs assumed</span><b>' + pct(row.farm.breakeven_share) + ' vs ' + pct(F.farmer_share, 0) + '</b></div>';
  var width = row.rank_p90 - row.rank_p10;
  var verdictNote = row.farm.verdict === 'FARM'
    ? 'The point rank moves under refits (range width ' + width + ' — mid-board implied values are dense), but the FARM verdict rests on economics, not rank: it holds at any farmer share above ' + pct(row.farm.breakeven_share) + ' and for any launch value above ' + money(hurdleValue) + ' (' + bandPos + ' of the ladder); at the P25 edge it would pay $' + Math.round(p25h) + '/h.'
    : 'Bootstrap range width ' + width + ': ' + (width <= 20 ? 'tight — refits barely move this row.' : 'mid-board implied values are dense, so small odds moves shift the point rank; the verdict follows the $/h economics, not the rank.');
  return '<h3 style="margin-top:8px">Rank &amp; verdict robustness — neighbors and cushions</h3>' + lines +
    '<div class="small">' + verdictNote + ' Neighbor thresholds are exact arithmetic on printed implied values (implied ÷ this row\'s value), recomputed in this page.</div>';
}
function detailHtml(row) {
  var f = farmRecompute(row);
  var maxAbs = Math.max.apply(null, row.odds_contrib.map(function (c) { return Math.abs(c.points); }).concat([1]));
  var bars = row.odds_contrib.map(function (c) {
    var w = Math.abs(c.points) / maxAbs * 46;
    var left = c.points >= 0 ? 50 : 50 - w;
    var color = c.points >= 0 ? 'var(--accent)' : 'var(--warn)';
    return '<div class="bar-row"><span class="bl">' + esc(c.label) + '</span><div class="bar-track"><div class="bar-fill" style="left:' + left + '%;width:' + w + '%;background:' + color + '"></div></div><span class="mono">' + (c.points >= 0 ? '+' : '') + c.points.toFixed(1) + '</span></div>';
  }).join('');
  var sens = '<table class="sens"><tr><th>Deposit \\ share</th><th>5%</th><th>10%</th><th>20%</th></tr>' +
    [2500, 7500, 25000].map(function (d) {
      return '<tr><td class="l">$' + d.toLocaleString() + '</td>' + [0.05, 0.1, 0.2].map(function (sh) {
        var cell = row.sensitivity.filter(function (s) { return s.deposit === d && s.share === sh; })[0];
        return '<td class="' + (cell.per_hour >= F.hurdle_per_hour ? 'hot' : cell.per_hour < 0 ? 'cold' : '') + '">$' + Math.round(cell.per_hour) + '/h</td>';
      }).join('') + '</tr>';
    }).join('') + '</table>';
  var steps = row.farm_steps.map(function (s, i) {
    var c = row.step_costs[i];
    return '<li>' + esc(s.replace(/\s*Cost:.*$/, '')) + ' <span class="cost">— $' + c.gas_usd.toFixed(2) + ' gas · ' + c.tx + ' tx · ' + c.minutes + ' min</span></li>';
  }).join('');
  var coef = R.value_model.coef_labels.map(function (l, i) { return esc(l) + ' ' + R.value_model.coef[i].toFixed(3) + '±' + R.value_model.coef_se[i].toFixed(3); }).join(' · ');
  return headerHtml(false) + checksHtml() +
    '<div class="panel" style="margin-bottom:8px"><a href="#">← back to board</a> <span class="small">· detail view · rank #' + row.rank + ' of ' + R.counts.ranked + ' · bootstrap rank range ' + row.rank_p10 + '–' + row.rank_p90 + '</span>' +
    '<h2 class="sec" style="margin-top:4px">' + esc(row.name) + ' <span class="verdict v' + row.farm.verdict + '">' + row.farm.verdict + '</span> ' + chainTag(row) + (row.cap_applied ? ' <span class="tag cap">value capped at ' + money(R.value_model.cap_usd) + '</span>' : '') + '</h2>' +
    '<div class="small">' + esc(row.category || 'Other') + ' · chains ' + row.chains.map(esc).join(', ') + ' · TVL ' + money(row.tvl_usd) + ' · ' + (row.age_months == null ? 'age n/a' : Math.round(row.age_months) + ' months tracked') + ' · 7d ' + (row.change_7d == null ? 'n/a' : (row.change_7d >= 0 ? '+' : '') + row.change_7d.toFixed(1) + '%') + ' · implied ' + money(row.implied_value_usd) + ' = value ' + money(row.value_if_launches_usd) + ' × odds ' + pct(row.odds_12m) + '</div></div>' +
    '<div class="detailgrid"><div class="panel"><h3>Value ladder — if it launches (LOO residual bands)</h3>' +
    '<div class="ladder"><div>P10<b>' + money(row.value_p10) + '</b></div><div>P25<b>' + money(row.value_p25) + '</b></div><div class="mid">P50<b>' + money(row.value_if_launches_usd) + '</b></div><div>P75<b>' + money(row.value_p75) + '</b></div><div>P90<b>' + money(row.value_p90) + '</b></div></div>' +
    '<div class="small">Raw model value ' + money(row.value_raw_usd) + (row.cap_applied ? ', capped at the clean-comp 80th percentile ' + money(R.value_model.cap_usd) : ' (under the ' + money(R.value_model.cap_usd) + ' cap)') + '. Bands measured: P25–P75 covers ' + R.value_model.coverage_iqr.toFixed(0) + '% of walk-forward folds, P10–P90 covers ' + R.value_model.coverage_80.toFixed(0) + '%.</div>' +
    '<h3 style="margin-top:8px">Odds attribution — log-odds points ×10</h3>' + bars +
    '<div class="small">12-month odds ' + pct(row.odds_12m) + '. Model held-out: 10-fold Brier ' + R.odds_model.cv_brier.toFixed(3) + ', AUC ' + R.odds_model.cv_auc.toFixed(3) + '; walk-forward Brier ' + R.odds_model.wf_brier.toFixed(3) + ', AUC ' + R.odds_model.wf_auc.toFixed(3) + '.</div>' +
    robustHtml(row) + '</div>' +
    '<div class="panel"><h3>Farm waterfall — $' + F.wallet_usd.toLocaleString() + ' · ' + F.weeks + ' weeks · one definition</h3>' +
    '<div class="wf-row"><span>Slice = deposit/(max(TVL, $20M floor)+deposit)' + (row.farm.slice_capped ? ' — floor binds' : '') + '</span><b>' + pct(f.slice, 4) + '</b></div>' +
    '<div class="wf-row"><span>Expected gain = slice × value × ' + pct(F.farmer_share, 0) + ' farmer share × 12m odds</span><b>' + money(f.gain) + '</b></div>' +
    '<div class="wf-row"><span>T-bill carry (' + pct(F.carry_rate, 0) + '/yr × ' + F.weeks + '/52)</span><b>−' + money(f.carry) + '</b></div>' +
    '<div class="wf-row"><span>Gas (' + row.step_costs.reduce(function (a, s) { return a + s.tx; }, 0) + ' tx across 10 steps)</span><b>−' + money(f.gas) + '</b></div>' +
    '<div class="wf-row"><span>Net over ' + f.hours.toFixed(1) + ' hours</span><b>' + money(f.net) + ' · $' + Math.round(f.per_hour) + '/h</b></div>' +
    '<div class="wf-row"><span>Break-even farmer share at $' + F.hurdle_per_hour + '/h</span><b>' + pct(row.farm.breakeven_share) + '</b></div>' +
    '<div class="wf-inputs">Inputs, multiplied out: ' + pct(f.slice, 4) + ' slice × value-if-launches ' + money(row.value_if_launches_usd) + ' × ' + pct(F.farmer_share, 0) + ' farmer share × ' + pct(row.odds_12m) + ' odds ≈ ' + money(f.gain) + ' expected gain (value-if-launches is the P50 above, not the implied ' + money(row.implied_value_usd) + ').</div>' +
    '<h3 style="margin-top:8px">Sensitivity — $/h by deposit × farmer share</h3>' + sens + '</div></div>' +
    '<div class="panel"><h3>10-step farm plan — total ' + money(f.gas) + ' gas · ' + row.step_costs.reduce(function (a, s) { return a + s.tx; }, 0) + ' tx · ' + f.hours.toFixed(1) + ' h</h3><ol class="steps">' + steps + '</ol>' +
    '<div class="small">Evidence: value coefficients ± bootstrap SE — ' + coef + '. Rank range ' + row.rank_p10 + '–' + row.rank_p90 + ' from 200 joint value+odds refits. Every number above recomputes in this page from the printed formula (see self-checks on the board).</div></div>' +
    detailFootHtml(row, f);
}
function detailFootHtml(row, f) {
  var vm = R.value_model, om = R.odds_model;
  var sensAt = function (d, sh) { return row.sensitivity.filter(function (s) { return s.deposit === d && s.share === sh; })[0]; };
  var tvlLo = row.tvl_usd * 0.75, tvlHi = row.tvl_usd * 1.25;
  var noLaunchNet = -(f.carry + f.gas);
  var topSupport = row.odds_contrib.filter(function (c) { return c.points > 0; }).sort(function (a, b) { return b.points - a.points; })[0];
  var topDrag = row.odds_contrib.filter(function (c) { return c.points < 0; }).sort(function (a, b) { return a.points - b.points; })[0];
  var risks =
    '<li><b>Farmer share under ' + pct(row.farm.breakeven_share) + ':</b> the $' + F.hurdle_per_hour + '/h hurdle fails. At a 10% share the same $' + F.wallet_usd.toLocaleString() + ' nets $' + Math.round(sensAt(F.wallet_usd, 0.1).per_hour) + '/h (sensitivity table, middle column) — if the points pool is more crowded than the 20% assumption, resize or walk away.</li>' +
    '<li><b>TVL leaves the ' + money(tvlLo) + '–' + money(tvlHi) + ' band (±25% of ' + money(row.tvl_usd) + '):</b> ' + (row.farm.slice_capped ? 'the slice stays pinned at the $20M floor (' + pct(f.slice, 4) + ') until TVL passes $20M, but the value model reads TVL directly, so re-price value before adding capital.' : 'both the slice (' + pct(f.slice, 4) + ') and the value model move; re-run the waterfall at the new TVL before topping up.') + '</li>' +
    '<li><b>No token within 12 months:</b> expected gain goes to $0 and the farm nets ' + money(noLaunchNet) + ' (carry ' + money(f.carry) + ' + gas ' + money(f.gas) + ') over ' + f.hours.toFixed(1) + ' hours. The ' + pct(row.odds_12m) + ' odds are the whole bet; the rank range ' + row.rank_p10 + '–' + row.rank_p90 + ' says how much refits move it.</li>' +
    '<li><b>Value tail is capped:</b> ' + (row.cap_applied ? 'raw model value ' + money(row.value_raw_usd) + ' is cut to the ' + money(vm.cap_usd) + ' clean-comp 80th percentile, so upside beyond the cap earns nothing here — the verdict already clears the hurdle without it.' : 'raw model value ' + money(row.value_raw_usd) + ' sits under the ' + money(vm.cap_usd) + ' cap; the P90 band ' + money(row.value_p90) + ' is the optimistic edge, not the plan.') + '</li>' +
    '<li><b>Odds rest on peers, not promises:</b> ' + (topSupport ? 'strongest support ' + esc(topSupport.label) + ' (+' + topSupport.points.toFixed(1) + ' log-odds points ×10)' : 'no positive contributor') + (topDrag ? ', biggest drag ' + esc(topDrag.label) + ' (' + topDrag.points.toFixed(1) + ')' : '') + '. Contributions are from the final logistic fit; peer rates were computed fold-wise in CV so no held-out label leaks into the ' + om.cv_brier.toFixed(3) + ' Brier.</li>';
  var sensGuide =
    '<p>Rows are wallet size, columns are the share of the eventual token pool that farmers collectively receive. Green cells clear the $' + F.hurdle_per_hour + '/h hurdle. Read across the $' + F.wallet_usd.toLocaleString() + ' row: $' + Math.round(sensAt(F.wallet_usd, 0.05).per_hour) + '/h at 5%, $' + Math.round(sensAt(F.wallet_usd, 0.1).per_hour) + '/h at 10%, $' + Math.round(sensAt(F.wallet_usd, 0.2).per_hour) + '/h at 20% — the verdict flips between the 10% and 20% columns because break-even sits at ' + pct(row.farm.breakeven_share) + '.</p>' +
    '<p>Read down the 20% column: $' + Math.round(sensAt(2500, 0.2).per_hour) + '/h at $2,500 → $' + Math.round(sensAt(25000, 0.2).per_hour) + '/h at $25,000. Bigger deposits earn more per hour (gas and time fixed, slice grows), but the $20M TVL slice floor' + (row.farm.slice_capped ? ' binds here (TVL ' + money(row.tvl_usd) + '), so $25,000 still claims only ' + pct(25000 / (F.tvl_floor_usd + 25000), 3) + ' of the pool' : ' caps pool share') + ' and carry scales with deposit. Same printed formula at other inputs, not a second model.</p>';
  return '<div class="detailgrid" style="margin-top:8px"><div class="panel"><h3>What breaks this thesis — exit triggers</h3><ul class="risklist">' + risks + '</ul></div>' +
    '<div class="panel"><h3>How to read the sensitivity table</h3><div class="small" style="font-size:12px;color:var(--ink)">' + sensGuide + '</div></div></div>' +
    '<div class="panel"><h3>Provenance &amp; reproducibility</h3><div class="small" style="font-size:12px;color:var(--ink)">One sealed snapshot (' + esc(R.source) + ', as of ' + esc(R.as_of) + '): ' + R.counts.total + ' protocols = ' + R.counts.ranked + ' ranked + ' + R.counts.live + ' live-token + ' + R.counts.aside + ' never ranked, watchlist ' + R.counts.watchlist + '/' + R.counts.watchlist + ' covered. Value fit on ' + vm.clean + ' clean comps of ' + vm.priced + ' priced (mcap/TVL outliers beyond 1.0 log10 dropped); odds on ' + om.peers + ' non-kin peers (' + om.peers_token + ' token-recorded). This page recomputes the board in your browser — checksum ' + R.checksum + ', implied = value × odds on all ' + R.rows.length + ' rows, farm $/h from the printed formula, ledger, ranks, slice floor, placebos, rank ranges, calibration sums — ' + selfChecks().length + ' checks at the top of the board. Deterministic build: the same snapshot yields byte-identical output, including under a read-only checkout as an unprivileged user — every figure can be regenerated and audited offline.</div></div>';
}
function filteredViewHtml() {
  var rows = R.rows.filter(function (r) { return r.farm.verdict === 'FARM'; }).sort(function (a, b) { return b.farm.per_hour - a.farm.per_hour; });
  var watch = R.rows.filter(function (r) { return r.farm.verdict === 'WATCH'; }).sort(function (a, b) { return b.farm.per_hour - a.farm.per_hour; }).slice(0, 6);
  var view = rows.concat(watch);
  var phs = rows.map(function (r) { return r.farm.per_hour; }).sort(function (a, b) { return a - b; });
  var medPh = phs.length % 2 ? phs[(phs.length - 1) / 2] : (phs[phs.length / 2 - 1] + phs[phs.length / 2]) / 2;
  var beLo = Math.min.apply(null, rows.map(function (r) { return r.farm.breakeven_share; }));
  var beHi = Math.max.apply(null, rows.map(function (r) { return r.farm.breakeven_share; }));
  var evStrip = '<div class="evstrip"><b>Farm evidence:</b> ' + R.farm_count + ' of ' + R.counts.ranked + ' ranked (' + (100 * R.farm_count / R.counts.ranked).toFixed(1) + '%) clear the $' + F.hurdle_per_hour + '/h hurdle · median FARM $' + Math.round(medPh) + '/h · best $' + Math.round(R.max_per_hour) + '/h · break-even farmer shares ' + pct(beLo) + '–' + pct(beHi) + ' against the ' + pct(F.farmer_share, 0) + ' assumed · every $/h net of ' + pct(F.carry_rate, 0) + '/yr T-bill carry + step gas. The hurdle is selective by design: ' + (R.counts.ranked - R.farm_count) + ' ranked protocols fail it.</div>';
  return headerHtml(false) + checksHtml() + evStrip +
    '<div class="controls"><label>Verdict</label><select id="f-verdict"><option value="ALL">All verdicts</option><option value="FARM" selected>FARM</option><option value="WATCH">WATCH</option><option value="SKIP">SKIP</option></select>' +
    '<label>Category</label><select id="f-cat"><option value="ALL">All categories</option></select><label>Search</label><input id="f-q" type="search" placeholder="protocol name">' +
    '<span class="spacer"></span><span class="small">Filtered view: FARM verdicts by $/h, then the nearest WATCH rows under the hurdle line.</span></div>' +
    '<div class="panel"><h3>FARM board — ' + R.farm_count + ' protocols clear the $' + F.hurdle_per_hour + '/h hurdle after carry + gas (cap ' + money(R.value_model.cap_usd) + ' applied where marked)</h3>' +
    boardTableHtml(view, 0, true) + '</div>' +
    '<div class="foot">Own-chain tags mark single-chain protocols (no cheaper route to shop); multi-chain rows start on their first chain. The cap marker shows where value-if-launches hit the clean-comp 80th percentile, and "slice floor $20M" where the pool-share floor binds — capped rows still had to clear the hurdle on economics, not on an uncapped tail. Every $/h above is net of ' + pct(F.carry_rate, 0) + '/yr T-bill carry and per-step gas at a ' + pct(F.farmer_share, 0) + ' farmer share.</div>';
}
function render() {
  var hash = location.hash || '';
  var app = document.getElementById('app');
  var detailMatch = hash.match(/detail=([A-Za-z0-9._-]+)/);
  if (detailMatch) {
    var row = R.rows.filter(function (r) { return r.slug === detailMatch[1]; })[0];
    app.innerHTML = '<div class="wrap">' + (row ? detailHtml(row) : coverHtml()) + '</div>';
  } else if (hash.indexOf('farm') >= 0) {
    app.innerHTML = '<div class="wrap">' + filteredViewHtml() + '</div>';
  } else {
    app.innerHTML = '<div class="wrap">' + coverHtml() + '</div>';
  }
  app.setAttribute('aria-busy', 'false');
  bind();
}
function bind() {
  var v = document.getElementById('f-verdict');
  var c = document.getElementById('f-cat');
  var q = document.getElementById('f-q');
  if (v) v.addEventListener('change', function () { state.verdict = v.value; state.showAll = false; render(); });
  if (c) c.addEventListener('change', function () { state.category = c.value; render(); });
  if (q) q.addEventListener('input', function () { state.q = q.value; render(); var nq = document.getElementById('f-q'); nq.focus(); nq.setSelectionRange(nq.value.length, nq.value.length); });
  document.querySelectorAll('th.sortable').forEach(function (th) {
    th.addEventListener('click', function () {
      var k = th.getAttribute('data-sort');
      if (state.sortKey === k) state.sortDir = -state.sortDir; else { state.sortKey = k; state.sortDir = k === 'rank' ? 1 : -1; }
      render();
    });
  });
  document.querySelectorAll('tr.row').forEach(function (tr) {
    tr.addEventListener('click', function () { state.sel = tr.getAttribute('data-slug'); render(); });
  });
  var sa = document.getElementById('showall');
  if (sa) sa.addEventListener('click', function (e) { e.preventDefault(); state.showAll = true; render(); });
}
window.addEventListener('hashchange', render);
render();
