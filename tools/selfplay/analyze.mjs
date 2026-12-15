#!/usr/bin/env node
// 実験の結果を、museが読める小さな要約（JSON）にする。
// 試合ごとの生データ（selfplay-results/）は git に入れないので、解釈に要る数字だけをここで集計し、
// docs/experiments/ に置く。ログの本文やカード名の並びは含めない（数と比率、ハッシュだけ）。
//
// 使い方:
//   # 1本の実行の内訳
//   node tools/selfplay/analyze.mjs --run selfplay-results/x [--out docs/experiments/x-summary.json]
//   # 処置と対照（同じシード・同じデッキ）の比較
//   node tools/selfplay/analyze.mjs --treat selfplay-results/t --ctrl selfplay-results/c [--label P3-01-検証] [--out ...]
//
// 勝率はデッキA の勝率。組を単位にした差（処置 − 対照）は stats.mjs の pairedDiff と同じ計算。
import fs from "node:fs";
import path from "node:path";
import { wilson, pairedDiff } from "./stats.mjs";
import { contentHashOf } from "./engine-host.mjs";

export const ANALYZE_VERSION = "1.8.0"; // 1.8.0: 条件にカード中身のハッシュ（contentHash）。1.1.0: きぜつ後の繰り上げの集計（CLI 1.4.0 の promotions）。1.2.0: ログが違った試合の内訳（CLI 1.5.0 の lookPromotions）。1.3.0: 繰り上げの記録で比べた相手（CLI 1.6.0 の promoRef）を条件に出し、処置と対照で揃っているか確かめる。1.4.0: 入れ替えの判断の集計（CLI 1.7.0 の switches・lookSwitches）と、ログが違った試合の内訳に「実際の入れ替え」を足す。1.5.0: 攻撃開始の条件の集計（CLI 1.8.0 の gate）と最初の攻撃の番（firstAttack）。内訳に「攻撃が止まった」を足す。1.6.0: エネルギー手貼りの判断の集計（CLI 1.9.0 の attaches）、最初の攻撃者の内訳（firstAttacker）、繰り上げ・入れ替え・手貼りのどれかが違った試合（judgements）。内訳に「実際の手貼り」を足す。1.7.0: G-L08 サイド落ち確認の集計（CLI 1.10.0 の prizeCheck）。内訳に「実際のサイド落ち確認」を足す

export function readRun(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  const games = fs.readFileSync(path.join(dir, "games.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { meta, games };
}

const round = (x, d = 4) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
function winRate(rows) {
  const ok = rows.filter((r) => r.status === "ok" && (r.winnerDeck === "A" || r.winnerDeck === "B"));
  const w = ok.filter((r) => r.winnerDeck === "A").length;
  const ci = wilson(w, ok.length);
  return { deckAWins: w, decided: ok.length, rate: ci ? round(ci.p) : null, wilson95: ci ? [round(ci.lo), round(ci.hi)] : null };
}

/**
 * きぜつ後の繰り上げの集計（CLI 1.4.0 以降の記録だけ。無ければ null）。デッキ・経路ごとに、
 * 繰り上げの回数、ベンチに2匹以上いた回数、既定の方針なら違うポケモンを選んでいた回数、
 * それが1回以上あった試合の数。effectiveGames はデッキごとに、どれかの経路で既定と違う選択をした試合の数
 */
export function promotionStats(games) {
  const withRec = games.filter((r) => r.promotions);
  if (!withRec.length) return null;
  const out = { gamesWithRecord: withRec.length, A: {}, B: {}, effectiveGames: { A: 0, B: 0 } };
  for (const r of withRec) {
    for (const deck of ["A", "B"]) {
      let eff = false;
      for (const [p, e] of Object.entries(r.promotions[deck] || {})) {
        const a = out[deck][p] || (out[deck][p] = { promotions: 0, multi: 0, diffFromBaseline: 0, gamesWithDiff: 0 });
        a.promotions += e.n; a.multi += e.multi; a.diffFromBaseline += e.diffFromBaseline;
        if (e.diffFromBaseline) { a.gamesWithDiff++; eff = true; }
      }
      if (eff) out.effectiveGames[deck]++;
    }
  }
  out.effectiveRate = { A: round(out.effectiveGames.A / withRec.length), B: round(out.effectiveGames.B / withRec.length) };
  return out;
}

/**
 * 入れ替えの判断の集計（CLI 1.7.0 の switches）。デッキごとに、判断の回数、保留出しの直後の盤面での回数、
 * 比べる相手の方針と違う判断だった回数と試合数、保留出しの直後の番に「にげる」で入れ替えた回数と試合数
 */
export function switchStats(games) {
  const withRec = games.filter((r) => r.switches);
  if (!withRec.length) return null;
  const z = () => ({ decisions: 0, heldDecisions: 0, diffFromBaseline: 0, gamesWithDiff: 0, heldRetreats: 0, gamesWithHeldRetreat: 0, lookDecisions: 0, lookDiff: 0 });
  const out = { gamesWithRecord: withRec.length, A: z(), B: z() };
  for (const r of withRec) {
    for (const deck of ["A", "B"]) {
      const e = r.switches[deck]; if (!e) continue;
      const a = out[deck];
      a.decisions += e.n; a.heldDecisions += e.held; a.diffFromBaseline += e.diffFromBaseline; a.heldRetreats += e.heldRetreats;
      if (e.diffFromBaseline) a.gamesWithDiff++;
      if (e.heldRetreats) a.gamesWithHeldRetreat++;
      const l = r.lookSwitches && r.lookSwitches[deck];
      if (l) { a.lookDecisions += l.n; a.lookDiff += l.diffFromBaseline; }
    }
  }
  for (const deck of ["A", "B"]) out[deck].effectiveRate = round(out[deck].gamesWithDiff / withRec.length);
  return out;
}

/**
 * 攻撃開始の条件の集計（CLI 1.8.0 の gate・firstAttack）。デッキごとに、条件が閉じていて攻撃が合法だった回数、
 * そのうち比べる相手の方針なら攻撃していた回数（攻撃が止まった回数）と試合数、選んだ手が違った回数と試合数、最初の攻撃の番（自分の何番目の番か）の平均と、
 * 攻撃しないまま終わった試合の数
 */
export function gateStats(games) {
  const withRec = games.filter((r) => r.gate);
  if (!withRec.length) return null;
  const out = { gamesWithRecord: withRec.length };
  for (const deck of ["A", "B"]) {
    const a = { closed: 0, stopped: 0, gamesStopped: 0, changed: 0, gamesChanged: 0, firstAttackTurnMean: null, gamesWithoutAttack: 0 };
    let sum = 0, n = 0;
    for (const r of withRec) {
      const g = r.gate[deck];
      if (g) { a.closed += g.closed; a.stopped += g.stopped; if (g.stopped) a.gamesStopped++; a.changed += g.changed || 0; if (g.changed) a.gamesChanged++; }
      const fa = r.firstAttack ? r.firstAttack[deck] : null;
      if (fa == null) a.gamesWithoutAttack++; else { sum += fa; n++; }
    }
    a.firstAttackTurnMean = n ? round(sum / n, 3) : null;
    a.effectiveRate = round(a.gamesStopped / withRec.length);
    out[deck] = a;
  }
  return out;
}

/**
 * エネルギー手貼りの判断と、攻撃者の順序の確認（CLI 1.9.0 の attaches・firstAttacker）。デッキごとに、手貼りの段の判断の回数と、
 * 比べる相手の方針なら違う対象だった回数・試合数、先読みの中の回数。最初の攻撃者の名前ごとの試合数（攻撃しなければ「なし」）。
 * judgementsEffective は、繰り上げ・入れ替え・手貼りのどれかで比べる相手と違う判断があった試合の数
 */
export function attackerStats(games) {
  const withRec = games.filter((r) => r.attaches);
  if (!withRec.length) return null;
  const out = { gamesWithRecord: withRec.length };
  const anyPromo = (o) => Object.values(o || {}).some((e) => e && e.diffFromBaseline > 0);
  for (const deck of ["A", "B"]) {
    const a = { attachDecisions: 0, attachDiff: 0, gamesWithAttachDiff: 0, lookAttachDecisions: 0, lookAttachDiff: 0, firstAttacker: {}, judgementsEffective: 0 };
    for (const r of withRec) {
      const e = r.attaches[deck];
      if (e) { a.attachDecisions += e.n; a.attachDiff += e.diffFromBaseline; if (e.diffFromBaseline) a.gamesWithAttachDiff++; }
      const l = r.lookAttaches && r.lookAttaches[deck];
      if (l) { a.lookAttachDecisions += l.n; a.lookAttachDiff += l.diffFromBaseline; }
      const fa = (r.firstAttacker && r.firstAttacker[deck]) || "なし";
      a.firstAttacker[fa] = (a.firstAttacker[fa] || 0) + 1;
      const sw = r.switches && r.switches[deck];
      if ((e && e.diffFromBaseline) || (sw && sw.diffFromBaseline) || (r.promotions && anyPromo(r.promotions[deck]))) a.judgementsEffective++;
    }
    a.attachEffectiveRate = round(a.gamesWithAttachDiff / withRec.length);
    a.judgementsEffectiveRate = round(a.judgementsEffective / withRec.length);
    out[deck] = a;
  }
  return out;
}

/**
 * G-L08 サイド落ち確認（CLI 1.10.0 の prizeCheck）。デッキごとに、記憶ができた（推論が確定した）試合、項が付いた回数、
 * 項で判断が変わった回数と試合、判断に関わるカードがサイドにあった試合（relA・relB。実際のサイドから数えた記録で、判断には使わない）
 */
export function prizeCheckStats(games) {
  const withRec = games.filter((r) => r.prizeCheck);
  if (!withRec.length) return null;
  const out = { gamesWithRecord: withRec.length };
  for (const deck of ["A", "B"]) {
    const a = { gamesMemo: 0, firstSetAtMean: null, applied: 0, changed: 0, gamesChanged: 0, gamesRelA: 0, gamesRelB: 0, gamesRelAny: 0 };
    let fsSum = 0;
    for (const r of withRec) {
      const e = r.prizeCheck[deck]; if (!e) continue;
      if (e.memoSets > 0) { a.gamesMemo++; fsSum += e.firstSetAt || 0; }
      a.applied += e.applied; a.changed += e.changed; if (e.changed) a.gamesChanged++;
      if (e.relA) a.gamesRelA++; if (e.relB) a.gamesRelB++; if (e.relA || e.relB) a.gamesRelAny++;
    }
    a.firstSetAtMean = a.gamesMemo ? round(fsSum / a.gamesMemo) : null;
    a.memoRate = round(a.gamesMemo / withRec.length);
    a.changedRate = round(a.gamesChanged / withRec.length);
    a.relAnyRate = round(a.gamesRelAny / withRec.length);
    out[deck] = a;
  }
  return out;
}

/** 1本の実行の内訳（失敗・引き分け、コインの勝者別、先攻・後攻別、担当側別） */
export function breakdown(games) {
  const by = (pred) => winRate(games.filter(pred));
  const ok = games.filter((r) => r.status === "ok");
  return {
    games: games.length,
    failures: games.filter((r) => r.status !== "ok").length,
    failureReasons: games.filter((r) => r.status !== "ok").reduce((m, r) => { const k = (r.failure && r.failure.reason) || r.status; m[k] = (m[k] || 0) + 1; return m; }, {}),
    draws: ok.filter((r) => r.winnerDeck == null).length,
    avgTurns: ok.length ? round(ok.reduce((a, r) => a + (r.turns || 0), 0) / ok.length, 2) : null,
    deckA: by(() => true),
    byCoinWinner: { A: by((r) => r.coinWinnerDeck === "A"), B: by((r) => r.coinWinnerDeck === "B") },
    byFirst: { deckAFirst: by((r) => r.deckAfirst === true), deckASecond: by((r) => r.deckAfirst === false) },
    bySide: { deckAyou: by((r) => r.deckAside === "you"), deckAcpu: by((r) => r.deckAside === "cpu") },
    firstChosenBy: games.reduce((m, r) => { const k = r.firstChosenBy || "none"; m[k] = (m[k] || 0) + 1; return m; }, {}),
    promotions: promotionStats(games),
    switches: switchStats(games),
    gate: gateStats(games),
    attacker: attackerStats(games),
    prizeCheck: prizeCheckStats(games),
  };
}

function conditions(meta) {
  return {
    experimentId: meta.experimentId, cliVersion: meta.cliVersion, engineCommit: (meta.engineCommit || "").slice(0, 7),
    worktreeDirty: meta.worktreeDirty, engineSourceHash: (meta.engineSourceHash || "").slice(0, 8), catalogHash: (meta.catalogHash || "").slice(0, 12), contentHash: contentHashOf(meta, 12),
    decks: { A: meta.decks.A.id, B: meta.decks.B.id },
    policies: { A: `${meta.policies.A.id}@${meta.policies.A.resolvedHash.slice(0, 8)}`, B: `${meta.policies.B.id}@${meta.policies.B.resolvedHash.slice(0, 8)}` },
    rulesApplied: { A: meta.policies.A.rulesApplied, B: meta.policies.B.rulesApplied },
    lookahead: { A: meta.lookahead.A, B: meta.lookahead.B, configHash: (meta.lookahead.configHash || "").slice(0, 8) },
    swap: meta.swap, first: meta.first || null, seeds: [meta.seedStart, meta.seedEnd], pairs: meta.pairs, seedMapping: meta.seedMapping,
    promoRef: meta.promoRef ? `${meta.promoRef.A.id}@${meta.promoRef.A.resolvedHash.slice(0, 8)}` : "baseline（エンジンの既定）",
  };
}

/** 処置と対照を比べてよいか（方針と先読み以外が同じか） */
export function comparability(mt, mc) {
  const problems = [];
  const same = (label, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(label); };
  same("シード範囲", [mt.seedStart, mt.seedEnd, mt.pairs, mt.games], [mc.seedStart, mc.seedEnd, mc.pairs, mc.games]);
  same("デッキ", [mt.decks.A, mt.decks.B], [mc.decks.A, mc.decks.B]);
  same("入れ替え方式", [mt.swap, mt.first], [mc.swap, mc.first]);
  same("エンジンのソース", mt.engineSourceHash, mc.engineSourceHash);
  same("カタログ", mt.catalogHash, mc.catalogHash);
  same("カード中身", contentHashOf(mt), contentHashOf(mc));
  same("停止条件", mt.limits, mc.limits);
  same("シードの渡し方", mt.seedMapping, mc.seedMapping);
  same("繰り上げの記録の比較相手", (mt.promoRef || null) && mt.promoRef.A.resolvedHash, (mc.promoRef || null) && mc.promoRef.A.resolvedHash);
  return problems;
}

/** 処置と対照で、試合ごとのログ（logHashNorm）が一致した数。コインの勝者別にも出す */
export function logIdentity(treat, ctrl) {
  const byId = new Map(ctrl.map((r) => [r.gameId, r]));
  const out = { all: { identical: 0, games: 0 }, byCoinWinner: { A: { identical: 0, games: 0 }, B: { identical: 0, games: 0 } }, missingHash: 0 };
  for (const r of treat) {
    const o = byId.get(r.gameId);
    if (!o) continue;
    if (!r.logHashNorm || !o.logHashNorm) { out.missingHash++; continue; }
    const eq = r.logHashNorm === o.logHashNorm;
    out.all.games++; if (eq) out.all.identical++;
    const k = r.coinWinnerDeck === o.coinWinnerDeck ? r.coinWinnerDeck : null;
    if (k === "A" || k === "B") { out.byCoinWinner[k].games++; if (eq) out.byCoinWinner[k].identical++; }
  }
  return out;
}

/**
 * 処置と対照でログが違った試合の内訳（処置側の記録で分ける。CLI 1.5.0 以降の記録だけ。無ければ null）。
 * realPromotion: 実際の繰り上げで既定と違う選択があった試合。lookaheadOnly: それは無いが、先読みの中の繰り上げ
 * （どちらかのデッキの先読みが予想した繰り上げ）で既定と違う選択があった試合。other: どちらも無い試合。
 * realSwitch（CLI 1.7.0 の記録があるときだけ）: 繰り上げは同じで、実際の入れ替えの判断が違った試合。
 * lookaheadOnly には先読みの中の入れ替えの判断の違いも含める。
 * realGate（CLI 1.8.0 の記録があるときだけ）: 繰り上げ・入れ替えは同じで、攻撃開始の条件が閉じたことで選んだ手が変わった試合
 * （攻撃が止まった、または攻撃が合法でなくなってほかの段の判断が変わった）。
 * realAttach（CLI 1.9.0 の記録があるときだけ）: それらは同じで、実際の手貼りの判断（段の判断）が違った試合。
 * 先読みの中の手貼りの判断の違いは lookaheadOnly に含める
 */
export function logDiffCauses(treat, ctrl) {
  const byId = new Map(ctrl.map((r) => [r.gameId, r]));
  if (!treat.some((r) => r.lookPromotions)) return null;
  const any = (o) => Object.values(o || {}).some((d) => Object.values(d || {}).some((e) => e.diffFromBaseline > 0));
  const anySw = (o) => Object.values(o || {}).some((e) => e && e.diffFromBaseline > 0);
  const hasSw = treat.some((r) => r.switches);
  const hasGate = treat.some((r) => r.gate);
  const hasAtt = treat.some((r) => r.attaches);
  const hasPc = treat.some((r) => r.prizeCheck);
  const anyStop = (o) => Object.values(o || {}).some((e) => e && (e.stopped > 0 || e.changed > 0));
  const out = { logDiffGames: 0, realPromotion: 0, lookaheadOnly: 0, other: 0 };
  if (hasSw) out.realSwitch = 0;
  if (hasGate) out.realGate = 0;
  if (hasAtt) out.realAttach = 0;
  if (hasPc) out.realPrizeCheck = 0;
  for (const r of treat) {
    const o = byId.get(r.gameId);
    if (!o || !r.logHashNorm || !o.logHashNorm || r.logHashNorm === o.logHashNorm) continue;
    out.logDiffGames++;
    if (any(r.promotions)) out.realPromotion++;
    else if (hasSw && anySw(r.switches)) out.realSwitch++;
    else if (hasGate && anyStop(r.gate)) out.realGate++;
    else if (hasAtt && anySw(r.attaches)) out.realAttach++;
    else if (hasPc && ["A", "B"].some((d) => r.prizeCheck && r.prizeCheck[d] && r.prizeCheck[d].changed > 0)) out.realPrizeCheck++;
    else if (hasAtt && anySw(r.lookAttaches)) out.lookaheadOnly++;
    else if (any(r.lookPromotions) || (hasSw && anySw(r.lookSwitches))) out.lookaheadOnly++;
    else out.other++;
  }
  return out;
}

export function analyzePair(treatDir, ctrlDir, label = null) {
  const t = readRun(treatDir), c = readRun(ctrlDir);
  const problems = comparability(t.meta, c.meta);
  const pd = pairedDiff(t.games, c.games);
  return {
    format: "selfplay-experiment-summary", analyzeVersion: ANALYZE_VERSION, label,
    note: "デッキA の勝率。差は 処置 − 対照 の組単位（同じ組IDの組スコアの差の平均と95%信頼区間）。失敗と引き分けは分母から外れる",
    comparable: problems.length === 0, comparabilityProblems: problems,
    conditions: { treatment: conditions(t.meta), control: conditions(c.meta) },
    pairedDiff: { pairs: pd.pairs, mean: round(pd.diff && pd.diff.mean), ci95: pd.diff ? [round(pd.diff.lo), round(pd.diff.hi)] : null, method: pd.diff && pd.diff.method, excludesZero: pd.significant },
    logIdentity: logIdentity(t.games, c.games),
    logDiffCauses: logDiffCauses(t.games, c.games),
    treatment: breakdown(t.games),
    control: breakdown(c.games),
  };
}

export function analyzeRun(dir, label = null) {
  const r = readRun(dir);
  return { format: "selfplay-run-summary", analyzeVersion: ANALYZE_VERSION, label, conditions: conditions(r.meta), ...breakdown(r.games) };
}

function parse(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) a[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
  return a;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const a = parse(process.argv.slice(2));
  let res;
  if (a.treat && a.ctrl) res = analyzePair(a.treat, a.ctrl, a.label || null);
  else if (a.run) res = analyzeRun(a.run, a.label || null);
  else { console.error("使い方: --run <実行の出力先> か、--treat <処置> --ctrl <対照>（--label, --out は任意）"); process.exit(2); }
  const text = JSON.stringify(res, null, 1) + "\n";
  if (a.out) { fs.mkdirSync(path.dirname(a.out), { recursive: true }); fs.writeFileSync(a.out, text); console.error("書き出した: " + a.out); }
  else process.stdout.write(text);
  if (res.comparable === false) { console.error("比べる条件が一致しない: " + res.comparabilityProblems.join("、")); process.exitCode = 1; }
}
