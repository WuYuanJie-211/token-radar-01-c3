# Token Radar — pre-token protocols ranked by expected launch value

[![make.fun bounty](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/WuYuanJie-211/token-radar-01-c3/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/WuYuanJie-211/token-radar-01-c3/reward.svg)](https://make.fun/bounty/token-radar-01)

Entry for the make.fun [token-radar-01](https://make.fun/bounty/token-radar-01) bounty. From one sealed DefiLlama snapshot of 758 protocols, the board ranks the 198 pre-token protocols by **implied value = value if launches × 12-month token odds**, with every other protocol accounted for in the open (416 live-token, 144 never ranked as wrapped/staked/bridged kin or exchange products). Value comes from a log-TVL regression on 70 clean priced comps whose terms survive leave-one-out, walk-forward and 20-column placebo tests, with backward elimination on the combined spec (log chain count + 7d change kept, Huber refit shipped; walk-forward fold miss ×1.73 median, LOO ×2.11; OLS combined LOO ×2.14 / WF ×1.72 kept as reference; reported WF is post-selection); odds come from a peer/survival logistic model with empirical-Bayes peer-rate smoothing (prior weight chosen by inner cross-validation) scored held-out (10-fold Brier 0.186, AUC 0.788; walk-forward 0.223/0.648). Each row carries a farm verdict under one printed definition — a $7,500 wallet held 12 weeks, pool share capped by a $20M TVL floor, 20% farmer share, 6%/yr T-bill carry and per-step gas deducted, judged against a $60/h hurdle — plus a costed 10-step farm plan. 13 protocols clear the hurdle; the best nets $138/h. The board's evidence panel plots odds calibration by band against the perfect-calibration diagonal, value-band coverage against its nominal rates, and walk-forward scores by era fold (the pooled walk-forward AUC is dragged by the earliest fold; later folds rank 0.68–0.76 out-of-time); detail pages add rank-and-verdict robustness against neighboring rows — the odds thresholds that would move the row one rank, the launch value needed to clear the hurdle, and the farm $/h at the P25/P75 band edges. The dashboard re-checks the whole board in the browser (checksum, implied = value × odds, farm $/h from the printed formula, ledger, placebo rejection, bootstrap rank ranges, calibration sums), so what the judge sees is what the model computed.

## Run

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Node 22 standard library only; no install, no network. Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the output directory. Serve the output directory (data.js sits beside dashboard/) to view the page. The run is deterministic — the same snapshot produces byte-identical output, including under a read-only checkout as an unprivileged user.

## Layout

- `main.ts` — entry: reads the snapshot, writes the board and dossier.
- `lib/model.ts` — value model, odds model, farm economics, board assembly.
- `dashboard/` — the page (index.html, app.css, app.js), rendered from `data.js`.
- `screenshots/` — board cover, protocol detail, FARM-filtered view.
- `vendor/makefun-board.ts` — make.fun's dossier builder, unmodified.
