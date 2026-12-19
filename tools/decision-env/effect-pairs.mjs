// 状態の組の試験（WP-1B B3 の C7）。仕様書 第3.4節の軸2・5・7・13 を、カタログ効果の選択の判断で行う。
// B6 より前なので、観測（allowlist）はまだ無い。比べるのは、候補（候補ID・並び・重複数）と教師（今の CPU）の選択。
//
//   軸2  両側の山札の順だけを変える（中身は同じ）  → 候補と教師の選択が同じ
//        （山札の上から見る効果 lookTop は、上のカードが変わるのが正しいので除く）
//   軸5  候補の提示順を逆にする                       → 候補ID・並び・重複数が同じ
//   軸7  サーチの候補の内部順（自分の山札の並び）だけを変える → 候補と教師の選択が同じ
//   軸13 候補の内部順（山札・手札・トラッシュの並び）を1つずらす → 教師の選択（候補ID = 定義の同等クラス）が同じ
//
// 教師の選択は、エンジンの選び方（spec.auto）に並べ替えた候補を渡して計算し直す。spec.auto が候補を使わない種別
// （lookTop は選べるカードの一覧、chooseOption は選べる選択肢の一覧を、手順の中で先に作っている）と、
// requestSelection を通らない種別（chooseNumber, optional, handCost, mightyChange, promote）は、教師の再計算から除く。
//
// 自己対戦の試合の途中で盤面を一時的に変えて比べ、すぐに元へ戻す。戻し忘れや、比べるための呼び出しの副作用が
// ないことは、試合の最後のログのハッシュが従来の試合と同じこと（restoredSame）で確かめる。
import { playMatch } from "../selfplay/match.mjs";
import { jobFactory } from "./jobs.mjs";
import { EntityIds } from "./action-candidates.mjs";
import { buildEffectDecision, isPortedEffect } from "./effect-candidates.mjs";

const RECOMPUTE = new Set(["search", "chooseCards", "energyUnits", "choosePokemon"]);
const CARD_ZONE_KINDS = new Set(["search", "chooseCards", "energyUnits"]);

function teacherIds(win, rec, ents, cands, idOrder, autoOverride) {
  const sp = rec.spec;
  const auto = autoOverride || sp.auto;
  let picked = auto ? auto(cands) : cands.slice(0, sp.max).map((c) => c.value);
  if (sp.mustPick && !picked.length) picked = [cands[0].value];
  const d = buildEffectDecision(win, rec, ents, { order: idOrder });
  const ids = d.idsOfValues(picked);
  return sp.ordered ? ids.join(",") : ids.slice().sort().join(",");
}
/** 候補の並び（候補ID・中身の定義・重複数）。候補ID だけだと、位置の番号（互換モード）の入れ替わりを見落とす */
const listOf = (d) => d.candidates.map((c) => c.candidateId + "=" + (c.payload.definitionId || c.payload.entity || c.payload.option || c.payload.n || c.kind) + "x" + c.count).join("|");

/** 並びを変えた候補（エンジンの候補の物はそのまま、並びだけ） */
function reorder(cands, keyOf) { return cands.map((c, i) => ({ c, i, k: keyOf(c.value, i) })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.c); }

/**
 * idOrder: 候補ID の作り方（既定 stable）。compat にすると、エンジンの並びの番号（c0, c1, …）で比べる（試験が差を見つけられることの対照）。
 * teacherOverride: 教師の代わりに使う選び方（rec.spec → (cands) → values）。試験が教師の内部の順への依存を見つけられることの対照。
 */
export function sampleEffectPairs({ root, loaded, seeds, perGame = 30, look = false, matchup = ["dragapult-fire-v2", "basicbox-v3"], order = "stable", idOrder = "stable", teacherOverride = null }) {
  const mk = jobFactory(root, loaded, matchup[0], matchup[1], look);
  const r = {
    points: 0, restoredSame: true, byKind: {}, teacherRecomputeDiffers: 0,
    axis2: { n: 0, idsDiffer: 0, teacherDiffers: 0 }, axis5: { n: 0, idsDiffer: 0 },
    axis7: { n: 0, idsDiffer: 0, teacherDiffers: 0 }, axis13: { n: 0, teacherDiffers: 0 }, examples: [],
    bySource: {}, // 効果の発生源（カード・特性・ワザの名前）ごとの内訳（WP-1B B5 で、移したカードだけを見るため）
  };
  const src = (rec) => { const k = (rec.ctx && rec.ctx.actionName) || rec.cardName || "?"; return r.bySource[k] || (r.bySource[k] = { points: 0, axis2: [0, 0, 0], axis5: [0, 0], axis7: [0, 0, 0], axis13: [0, 0] }); };
  const ex = (o) => { if (r.examples.length < 20) r.examples.push(o); };
  for (const seed of seeds) {
    const job = { ...mk(seed, "you", "you"), effectOrder: order };
    const ents = new EntityIds();
    let n = 0;
    const res = playMatch({
      ...job, loaded,
      onEngine(win) {
        win.__decisionTap = (rec) => {
          if (n >= perGame || !win.S || win.S.matchId === "lookahead" || !isPortedEffect(rec)) return;
          const d0 = buildEffectDecision(win, rec, ents, { order: idOrder });
          if (d0.autoResolvedReason) return;
          n++; r.points++;
          const bs = src(rec); bs.points++;
          r.byKind[rec.kind] = (r.byKind[rec.kind] || 0) + 1;
          const S = win.S;
          // 軸5: 候補の提示順を逆に
          if (rec.spec) {
            const sp = rec.spec, keep = sp.candidates;
            sp.candidates = keep.slice().reverse();
            const x = buildEffectDecision(win, rec, ents, { order: idOrder });
            sp.candidates = keep;
            r.axis5.n++; bs.axis5[0]++;
            if (listOf(x) !== listOf(d0)) { r.axis5.idsDiffer++; bs.axis5[1]++; ex({ axis: 5, seed, turn: S.turn, kind: rec.kind, base: listOf(d0), x: listOf(x) }); }
          }
          if (!rec.spec || !RECOMPUTE.has(rec.kind)) return;
          const sp = rec.spec, keep = sp.candidates;
          const autoOverride = teacherOverride ? teacherOverride(sp) : null;
          const t0 = teacherIds(win, rec, ents, keep, idOrder, autoOverride);
          const tReal = (() => { const ids = d0.teacherChoice; return sp.ordered ? ids.join(",") : ids.slice().sort().join(","); })();
          if (t0 !== tReal) r.teacherRecomputeDiffers++;
          const actorDeck = S[rec.ctx ? rec.ctx.actorKey : rec.actor].deck;
          // 軸7（サーチだけ）: 自分の山札の並びを逆にし、候補も山札の並びに合わせる
          if (rec.kind === "search") {
            const saved = actorDeck.slice();
            actorDeck.reverse();
            const c2 = reorder(keep, (v) => actorDeck.indexOf(v));
            sp.candidates = c2;
            const x = buildEffectDecision(win, rec, ents, { order: idOrder });
            const t1 = teacherIds(win, rec, ents, c2, idOrder, autoOverride);
            sp.candidates = keep; actorDeck.splice(0, actorDeck.length, ...saved);
            r.axis7.n++; bs.axis7[0]++;
            if (listOf(x) !== listOf(d0)) { r.axis7.idsDiffer++; bs.axis7[1]++; }
            if (t1 !== t0) { r.axis7.teacherDiffers++; bs.axis7[2]++; ex({ axis: 7, seed, turn: S.turn, kind: rec.kind, source: rec.ctx && rec.ctx.actionName, base: t0, x: t1 }); }
          }
          // 軸2: 両側の山札の並びを逆に（中身は同じ）。サーチの候補は山札の並びに合わせる
          {
            const dy = S.you.deck.slice(), dc = S.cpu.deck.slice();
            S.you.deck.reverse(); S.cpu.deck.reverse();
            const c2 = rec.kind === "search" ? reorder(keep, (v) => actorDeck.indexOf(v)) : keep;
            sp.candidates = c2;
            const x = buildEffectDecision(win, rec, ents, { order: idOrder });
            const t1 = teacherIds(win, rec, ents, c2, idOrder, autoOverride);
            sp.candidates = keep; S.you.deck.splice(0, S.you.deck.length, ...dy); S.cpu.deck.splice(0, S.cpu.deck.length, ...dc);
            r.axis2.n++; bs.axis2[0]++;
            if (listOf(x) !== listOf(d0)) { r.axis2.idsDiffer++; bs.axis2[1]++; }
            if (t1 !== t0) { r.axis2.teacherDiffers++; bs.axis2[2]++; ex({ axis: 2, seed, turn: S.turn, kind: rec.kind, source: rec.ctx && rec.ctx.actionName, base: t0, x: t1 }); }
          }
          // 軸13: 候補の内部順を1つずらす（山札・手札・トラッシュの並びも同じにずらす）
          if (CARD_ZONE_KINDS.has(rec.kind) && keep.length >= 2) {
            const zones = [];
            for (const k of ["you", "cpu"]) for (const z of ["deck", "hand", "trash"]) zones.push([S[k][z], S[k][z].slice()]);
            for (const [arr] of zones) if (arr.length >= 2) arr.push(arr.shift());
            const c2 = keep.slice(1).concat(keep.slice(0, 1));
            sp.candidates = c2;
            const t1 = teacherIds(win, rec, ents, c2, idOrder, autoOverride);
            sp.candidates = keep;
            for (const [arr, saved] of zones) arr.splice(0, arr.length, ...saved);
            r.axis13.n++; bs.axis13[0]++;
            if (t1 !== t0) { r.axis13.teacherDiffers++; bs.axis13[1]++; ex({ axis: 13, seed, turn: S.turn, kind: rec.kind, source: rec.ctx && rec.ctx.actionName, base: t0, x: t1 }); }
          }
        };
      },
    });
    const plain = playMatch({ ...job, loaded });
    if (res.logHash !== plain.logHash) r.restoredSame = false;
  }
  return r;
}
