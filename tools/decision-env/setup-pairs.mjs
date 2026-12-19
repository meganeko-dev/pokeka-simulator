// 状態の組の試験（WP-1B B4 の C7 の一部）。仕様書 第3.4節の軸を、準備・繰り上げ・サイドの位置・ベンチ上限の超過の判断で行う。
// B6 より前なので、観測（allowlist）はまだ無い。比べるのは、候補（候補ID と並び）と教師（今の CPU）の選択。
//
//   setupActive・setupBench（準備の配置）
//     軸5  手札の並びを逆にする                → 候補ID と並びが同じ（手札の並びは候補に入らない）
//     軸13 手札の並びを回す（内部の順の違い）  → 教師の選択（定義の列）が同じ
//     軸6  未来の乱数だけを変える              → 候補と教師の選択が同じ
//   promote（attackKO）・benchOverflow
//     軸5  ベンチの並びを逆にする              → 候補ID の集合が同じ（ベンチの位置は公開なので、並びと教師は動いてよい。数えるだけ）
//     軸6  未来の乱数だけを変える              → 候補と教師の選択が同じ
//   prizePosition（サイドの位置）
//     軸3  自分のサイドの中身を自分の山札と入れ替える → 候補と教師の選択（位置）が同じ
//     軸4  相手のサイドの中身を相手の山札と入れ替える → 同上
//     軸12 サイドの記憶（prizeInfo）を消す            → 同上
//
// 自己対戦の試合の途中で盤面を一時的に変えて比べ、すぐに元へ戻す。戻し忘れが無いことは、試合のログのハッシュが
// 素の試合と同じことで確かめる（restoredSame）。
import { playMatch } from "../selfplay/match.mjs";
import { jobFactory, MATCHUPS } from "./jobs.mjs";
import { EntityIds } from "./action-candidates.mjs";
import { buildEffectDecision } from "./effect-candidates.mjs";

const AX = ["axis3", "axis4", "axis5", "axis6", "axis12", "axis13"];

export function sampleSetupPairs({ root, loaded, seeds, perGame = 40, look = false, matchup = MATCHUPS.main, variants = [["you", "you"], ["cpu", "cpu"]] }) {
  const mk = jobFactory(root, loaded, matchup[0], matchup[1], look);
  const res = { points: 0, byKind: {}, restoredSame: true };
  for (const a of AX) res[a] = { n: 0, idsDiffer: 0, teacherDiffers: 0, teacherDiffersByKind: {}, sameSetWhenDiffers: 0, examples: [] };
  const note = (ax, kind, ids, teach, ex) => {
    const r = res[ax]; r.n++;
    if (ids) r.idsDiffer++;
    if (teach) {
      r.teacherDiffers++; r.teacherDiffersByKind[kind] = (r.teacherDiffersByKind[kind] || 0) + 1;
      if (ex && ex.base != null && ex.base.split(",").sort().join(",") === ex.other.split(",").sort().join(",")) r.sameSetWhenDiffers++; // 選んだ物の組は同じで、順だけ違う
    }
    if ((ids || teach) && r.examples.length < 5) r.examples.push({ kind, ...ex });
  };
  for (const seed of seeds) for (const [side, first] of variants) {
    for (const firstMode of [first, null]) {
      const job = { ...mk(seed, side, first), first: firstMode };
      const plain = playMatch({ ...job, loaded });
      let n = 0;
      const ents = new EntityIds();
      const out = playMatch({ ...job, loaded, onEngine(win) {
        win.__decisionTap = (rec) => {
          if (win.S && win.S.matchId === "lookahead") return;
          if (n >= perGame) return;
          const k = rec.kind === "promote" ? (rec.path === "attackKO" ? "promote" : null) : rec.kind;
          if (!["setupActive", "setupBench", "promote", "benchOverflow", "prizePosition"].includes(k)) return;
          n++; res.points++; res.byKind[k] = (res.byKind[k] || 0) + 1;
          probe(win, rec, k, ents, note);
        };
      } });
      if (out.logHash !== plain.logHash) res.restoredSame = false;
    }
  }
  return res;
}

const ids = (d) => d.candidates.map((c) => c.candidateId + "x" + c.count).join("|");
const idSet = (d) => d.candidates.map((c) => c.candidateId).sort().join("|");
const teach = (d) => d.teacherChoice.join(",");

/** その時点の教師の選択を、エンジンの関数で作り直した記録 */
function teacherRec(win, rec, k) {
  const S = win.S, side = rec.actor;
  if (k === "setupActive" || k === "setupBench") {
    const c = S[side];
    let basics = c.hand.filter((x) => x.kind === "pokemon" && win.isBasicPokemon(x.name));
    const dk = (n) => win.catalogDefinitionId(n) || "name:" + n;
    basics = basics.map((x, i) => ({ x, s: win.cpuActiveScore(x.name, side), k: dk(x.name), i })).sort((a, b) => (b.s - a.s) || (a.k < b.k ? -1 : a.k > b.k ? 1 : a.i - b.i)).map((o) => o.x);
    if (k === "setupActive") return { ...rec, cands: basics, chosenIdx: 0 };
    const benchMax = rec.benchMax; let nb = c.bench.length; const pick = [];
    basics.forEach((cd) => { if (nb >= benchMax) return; pick.push(cd); nb++; });
    return { ...rec, cands: basics, chosen: pick };
  }
  if (k === "promote") {
    const bench = S[side].bench;
    const ix = win.cpuPromoteIndex(side, bench, "attackKO", (bp) => win.cpuRemain(bp) + (win.cpuDeficit(bp, S, side).deficit === 0 ? 200 : 0), { koName: rec.koName });
    return { ...rec, cands: bench, chosenIdx: ix };
  }
  if (k === "benchOverflow") {
    const sd = S[side];
    const sorted = sd.bench.slice().sort((a, b) => { const ra = a.hp - a.dmg, rb = b.hp - b.dmg; if (ra !== rb) return ra - rb; return win.prizeValueOf(a.name) - win.prizeValueOf(b.name); });
    return { ...rec, cands: sd.bench, chosen: sorted.slice(0, rec.excess) };
  }
  if (k === "prizePosition") {
    const v = win.projectView(S, side);
    return { ...rec, nPrizes: S[side].prizes.length, chosen: v[side].prizes.map((p) => p.prizePos).slice(0, rec.chosen.length) };
  }
  return rec;
}

function probe(win, rec, k, ents, note) {
  const S = win.S, side = rec.actor, opp = side === "you" ? "cpu" : "you";
  const build = (r) => buildEffectDecision(win, r, ents);
  const base = build(teacherRec(win, rec, k));
  // 軸6: 未来の乱数だけを変える
  {
    const save = win._rngState; win._rngState = (save ^ 0x5bd1e995) >>> 0;
    const d = build(teacherRec(win, rec, k));
    win._rngState = save;
    note("axis6", k, ids(d) !== ids(base), teach(d) !== teach(base), {});
  }
  if (k === "setupActive" || k === "setupBench") {
    const hand = S[side].hand, save = hand.slice();
    for (const [ax, perm] of [["axis5", (a) => a.slice().reverse()], ["axis13", (a) => a.slice(1).concat(a.slice(0, 1))]]) {
      const p = perm(save); hand.length = 0; for (const x of p) hand.push(x);
      const d = build(teacherRec(win, rec, k));
      hand.length = 0; for (const x of save) hand.push(x);
      note(ax, k, ids(d) !== ids(base), teach(d) !== teach(base), { base: teach(base), other: teach(d) });
    }
  } else if (k === "promote" || k === "benchOverflow") {
    const bench = S[side].bench, save = bench.slice();
    bench.reverse();
    const d = build(teacherRec(win, rec, k));
    bench.length = 0; for (const x of save) bench.push(x);
    // ベンチの位置は公開情報。候補ID の集合が同じことだけを求め、教師が動いた数は記録する
    note("axis5", k, idSet(d) !== idSet(base), false, {});
    if (teach(d) !== teach(base)) note("axis5", k + ":teacherMovedWithPublicBench", false, false, {});
  } else if (k === "prizePosition") {
    const swap = (who) => {
      const sd = S[who], pz = sd.prizes.slice(), dk = sd.deck.slice();
      const m = Math.min(pz.length, dk.length);
      for (let i = 0; i < m; i++) { sd.prizes[i] = dk[dk.length - 1 - i]; sd.deck[dk.length - 1 - i] = pz[i]; }
      return () => { for (let i = 0; i < pz.length; i++) sd.prizes[i] = pz[i]; for (let i = 0; i < dk.length; i++) sd.deck[i] = dk[i]; };
    };
    for (const [ax, who] of [["axis3", side], ["axis4", opp]]) {
      const undo = swap(who);
      const d = build(teacherRec(win, rec, k));
      undo();
      note(ax, k, ids(d) !== ids(base), teach(d) !== teach(base), {});
    }
    {
      const save = S.prizeInfo; S.prizeInfo = null;
      const d = build(teacherRec(win, rec, k));
      S.prizeInfo = save;
      note("axis12", k, ids(d) !== ids(base), teach(d) !== teach(base), {});
    }
  }
}
