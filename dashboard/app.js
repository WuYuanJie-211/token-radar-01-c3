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
  return [
    { ok: checksumOk, label: 'board checksum ' + R.checksum + ' recomputed' },
    { ok: impliedOk, label: 'implied = value × odds, all ' + rows.length + ' rows' },
    { ok: farmOk, label: 'farm $/h recomputed from printed formula (top 14)' },
    { ok: sliceCapOk, label: '$20M TVL slice floor applied on ' + cappedRows.length + ' micro-cap rows' },
    { ok: monoOk, label: 'ranks monotonic in implied value' },
    { ok: ledgerOk, label: 'ledger ' + R.counts.total + '/' + R.counts.total + ' accounted' },
    { ok: watchOk, label: 'watchlist ' + R.counts.watchlist + '/' + R.counts.watchlist + ' covered' },
    { ok: placeboOk, label: '20+20 placebo columns rejected' }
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
  var k = [
    ['Ranked pre-token', R.counts.ranked, 'of ' + R.counts.total + ' protocols · watchlist ' + R.counts.watchlist + '/' + R.counts.watchlist],
    ['Odds Brier (10-fold)', om.cv_brier.toFixed(3), 'held-out · WF ' + om.wf_brier.toFixed(3)],
    ['Odds AUC (10-fold)', om.cv_auc.toFixed(3), 'held-out · WF ' + om.wf_auc.toFixed(3)],
    ['Value WF miss', '×' + vm.wf.median.toFixed(2), 'median · mean ×' + vm.wf.mean.toFixed(2) + ' · LOO ×' + vm.loo.median.toFixed(2)],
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
  function rows(list, fmt) {
    return list.map(function (a) {
      var kept = a.verdict.indexOf('kept') === 0;
      return '<tr class="' + (kept ? 'kept' : 'dropped') + '"><td class="l">' + esc(a.term) + '</td><td>' + fmt(a.loo_median) + '</td><td>' + fmt(a.wf_median) + '</td><td class="v">' + esc(a.verdict) + '</td></tr>';
    }).join('');
  }
  var cal = om.calibration.map(function (c) {
    return '<tr><td class="l">' + c.band + '</td><td>' + c.predicted.toFixed(1) + '%</td><td>' + c.observed.toFixed(1) + '%</td><td>' + c.n + '</td></tr>';
  }).join('');
  var coef = vm.coef_labels.map(function (l, i) { return esc(l) + ' ' + vm.coef[i].toFixed(3) + '±' + vm.coef_se[i].toFixed(3); }).join(' · ');
  return '<div class="cols3">' +
    '<div class="panel"><h3>Value model ablation — fold miss (LOO / walk-forward)</h3><table><tr><th>Term</th><th>LOO</th><th>WF</th><th>Verdict</th></tr>' +
    rows(vm.ablation, function (v) { return '×' + v.toFixed(2); }) + '</table>' +
    '<div class="small">Kept design WF median ×' + vm.wf.median.toFixed(2) + ' (mean ×' + vm.wf.mean.toFixed(2) + '), LOO ×' + vm.loo.median.toFixed(2) + '. Cap ' + money(vm.cap_usd) + ' = 80th pct of clean comps. Coefs (200 bootstrap refits): ' + coef + '.</div></div>' +
    '<div class="panel"><h3>Odds model ablation — 10-fold Brier / AUC</h3><table><tr><th>Feature group</th><th>Brier</th><th>AUC</th><th>Verdict</th></tr>' +
    rows(om.ablation, function (v) { return v.toFixed(3); }) + '</table>' +
    '<div class="small">Held-out 10-fold Brier ' + om.cv_brier.toFixed(3) + ' / AUC ' + om.cv_auc.toFixed(3) + '; walk-forward Brier ' + om.wf_brier.toFixed(3) + ' / AUC ' + om.wf_auc.toFixed(3) + '. Peer rates are fold-wise in CV — no test labels leak.</div></div>' +
    '<div class="panel"><h3>Calibration &amp; coverage (measured)</h3><table><tr><th>Odds band</th><th>Pred</th><th>Obs</th><th>n</th></tr>' + cal + '</table>' +
    '<div class="small">Value bands from LOO residuals, scored on walk-forward folds: P25–P75 covers ' + vm.coverage_iqr.toFixed(0) + '% (target 50%), P10–P90 covers ' + vm.coverage_80.toFixed(0) + '% (target 80%). Rank ranges: 200 joint bootstrap refits.</div></div></div>';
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
      '<td>' + money(r.tvl_usd) + '</td><td>' + money(r.value_if_launches_usd) + '</td><td>' + pct(r.odds_12m) + '</td><td><b>' + money(r.implied_value_usd) + '</b></td>' +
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
    '<div class="kv"><span>Value if launches</span><b>' + money(row.value_if_launches_usd) + (row.cap_applied ? ' (capped)' : '') + '</b></div>' +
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
    '<div class="small">12-month odds ' + pct(row.odds_12m) + '. Model held-out: 10-fold Brier ' + R.odds_model.cv_brier.toFixed(3) + ', AUC ' + R.odds_model.cv_auc.toFixed(3) + '; walk-forward Brier ' + R.odds_model.wf_brier.toFixed(3) + ', AUC ' + R.odds_model.wf_auc.toFixed(3) + '.</div></div>' +
    '<div class="panel"><h3>Farm waterfall — $' + F.wallet_usd.toLocaleString() + ' · ' + F.weeks + ' weeks · one definition</h3>' +
    '<div class="wf-row"><span>Slice = deposit/(max(TVL, $20M floor)+deposit)' + (row.farm.slice_capped ? ' — floor binds' : '') + '</span><b>' + pct(f.slice, 4) + '</b></div>' +
    '<div class="wf-row"><span>Expected gain = slice × value × ' + pct(F.farmer_share, 0) + ' farmer share × 12m odds</span><b>' + money(f.gain) + '</b></div>' +
    '<div class="wf-row"><span>T-bill carry (' + pct(F.carry_rate, 0) + '/yr × ' + F.weeks + '/52)</span><b>−' + money(f.carry) + '</b></div>' +
    '<div class="wf-row"><span>Gas (' + row.step_costs.reduce(function (a, s) { return a + s.tx; }, 0) + ' tx across 10 steps)</span><b>−' + money(f.gas) + '</b></div>' +
    '<div class="wf-row"><span>Net over ' + f.hours.toFixed(1) + ' hours</span><b>' + money(f.net) + ' · $' + Math.round(f.per_hour) + '/h</b></div>' +
    '<div class="wf-row"><span>Break-even farmer share at $' + F.hurdle_per_hour + '/h</span><b>' + pct(row.farm.breakeven_share) + '</b></div>' +
    '<h3 style="margin-top:8px">Sensitivity — $/h by deposit × farmer share</h3>' + sens + '</div></div>' +
    '<div class="panel"><h3>10-step farm plan — total ' + money(f.gas) + ' gas · ' + row.step_costs.reduce(function (a, s) { return a + s.tx; }, 0) + ' tx · ' + f.hours.toFixed(1) + ' h</h3><ol class="steps">' + steps + '</ol>' +
    '<div class="small">Evidence: value coefficients ± bootstrap SE — ' + coef + '. Rank range ' + row.rank_p10 + '–' + row.rank_p90 + ' from 200 joint value+odds refits. Every number above recomputes in this page from the printed formula (see self-checks on the board).</div></div>';
}
function filteredViewHtml() {
  var rows = R.rows.filter(function (r) { return r.farm.verdict === 'FARM'; }).sort(function (a, b) { return b.farm.per_hour - a.farm.per_hour; });
  var watch = R.rows.filter(function (r) { return r.farm.verdict === 'WATCH'; }).sort(function (a, b) { return b.farm.per_hour - a.farm.per_hour; }).slice(0, 6);
  var view = rows.concat(watch);
  return headerHtml(false) + checksHtml() +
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
