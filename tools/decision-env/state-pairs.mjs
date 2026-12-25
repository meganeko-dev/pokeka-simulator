// 状態の組の試験（WP-1B B2 の C7）。仕様書 第3.4節の軸5・6・9・13 を、番の行動の判断で行う。
// B6 より前なので、観測（allowlist）はまだ無い。比べるのは、候補（候補ID と並び）と教師（今の CPU）の選択。
//
//   軸5  手札とベンチの並びを入れ替える         → 候補ID の集合が同じ（並びは対象の公開位置に従って動いてよい）
//   軸6  未来の乱数だけを変える                   → 候補ID と並び、教師の選択が同じ
//   軸9  相手の山札・手札・サイドの中身を別のデッキのカードに入れ替える（枚数は同じ）
//                                                 → 候補ID と並び、教師の選択が同じ
//   軸13 手札の並びだけを変える（内部の順の違い） → 教師の選択の同等クラス（種類・定義・対象の個体）が同じ
//
// 自己対戦の試合の途中（番の行動の判断の点）で盤面を一時的に変えて比べ、すぐに元へ戻す。
// 戻し忘れや、比べるための呼び出しの副作用がないことは、試合の最後のログのハッシュが従来の試合と同じことで確かめる。
import fs from "node:fs";
import path from "node:path";
import { playMatch } from "../selfplay/match.mjs";
import { jobFactory } from "./jobs.mjs";
import { EntityIds, buildActionCandidates, teacherCandidateId } from "./action-candidates.mjs";

function idsOf(win, actor, ents) {
  const v = win.projectView(win.S, actor);
  const L = win.legalMoves(v, actor);
  return { v, L, ids: buildActionCandidates(win, actor, L, ents).candidates.map((c) => c.candidateId) };
}
function teacherOf(win, actor, ents, blocked) {
  const v = win.projectView(win.S, actor);
  const L = win.legalMoves(v, actor);
  const chosen = win.cpuChooseAction(v, L, actor, { ...blocked });
  return { id: teacherCandidateId(win, actor, chosen, ents).candidateId, chosen };
}
/** 同等クラス: 手札の個体は定義で、場の個体はそのまま（仕様書 第2.3節「同等の候補」） */
function classOf(win, actor, chosen) {
  if (!chosen) return "endTurn";
  const side = win.S[actor];
  const card = chosen.handIndex != null ? side.hand[chosen.handIndex] : null;
  return JSON.stringify([chosen.type, card ? card.name : chosen.cardName || null, chosen.target || null, chosen.benchIndex ?? null,
    chosen.targetZone || null, chosen.targetIdx ?? null, chosen.attackIndex ?? null, chosen.zone || null, chosen.idx ?? null]);
}
const sameSet = (a, b) => a.length === b.length && a.slice().sort().join("|") === b.slice().sort().join("|");

/**
 * seeds の試合（主対面、デッキA が自分・先攻）で、番の行動の判断ごとに軸を試す。1試合 perGame 点まで。
 * 返り値: { points, restoredSame, axis5, axis6, axis9, axis13, examples }
 */
export function samplePairs({ root, loaded, seeds, perGame = 15, look = false, matchup = ["dragapult-fire-v2", "basicbox-v3"], otherDeck = "mega-sharpedo-v1" }) {
  const mk = jobFactory(root, loaded, matchup[0], matchup[1], look);
  const other = JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/decks", otherDeck + ".json"), "utf8"));
  const otherCards = other.cards.flatMap((c) => Array.from({ length: c.count || 1 }, () => ({ name: c.name, kind: c.kind })));
  const r = {
    points: 0, restoredSame: true, teacherRecomputeDiffers: 0,
    axis5: { n: 0, idSetDiffers: 0 }, axis6: { n: 0, idsDiffer: 0, teacherDiffers: 0 },
    axis9: { n: 0, idsDiffer: 0, teacherDiffers: 0 }, axis13: { n: 0, classDiffers: 0, exactIdDiffers: 0 }, examples: [],
  };
  for (const seed of seeds) {
    const job = mk(seed, "you", "you");
    const ents = new EntityIds();
    let n = 0;
    const res = playMatch({
      ...job, loaded,
      onEngine(win) {
        win.__decisionTap = (rec) => {
          if (rec.kind !== "action" || n >= perGame) return;
          if (win.S.matchId === "lookahead") return;
          const actor = rec.actor, S = win.S, side = S[actor], opp = S[actor === "you" ? "cpu" : "you"];
          const real = rec.chosen ? win.findLegalMove(S, rec.chosen) : null;
          if (rec.chosen && (!real || !real.legal)) return; // エンジンが拒否する教師の手（判断ではない）
          n++; r.points++;
          const blocked = rec.blocked || {};
          const base = idsOf(win, actor, ents);
          const t0 = teacherOf(win, actor, ents, blocked);
          if (t0.id !== teacherCandidateId(win, actor, rec.chosen, ents).candidateId) r.teacherRecomputeDiffers++;
          // 軸5: 手札とベンチを逆順に
          { const h = side.hand.slice(), bn = side.bench.slice();
            side.hand.reverse(); side.bench.reverse();
            const x = idsOf(win, actor, ents);
            r.axis5.n++; if (!sameSet(x.ids, base.ids)) { r.axis5.idSetDiffers++; r.examples.push({ axis: 5, seed, turn: S.turn, base: base.ids, x: x.ids }); }
            side.hand.splice(0, side.hand.length, ...h); side.bench.splice(0, side.bench.length, ...bn); }
          // 軸13: 手札だけ1つずらす
          if (side.hand.length >= 2) {
            const h = side.hand.slice();
            const c0 = classOf(win, actor, t0.chosen);
            side.hand.push(side.hand.shift());
            const t1 = teacherOf(win, actor, ents, blocked);
            r.axis13.n++;
            const c1 = classOf(win, actor, t1.chosen);
            if (c1 !== c0) { r.axis13.classDiffers++; r.examples.push({ axis: 13, seed, turn: S.turn, base: t0.id, x: t1.id, baseClass: c0, xClass: c1 }); }
            if (t1.id !== t0.id) r.axis13.exactIdDiffers++;
            side.hand.splice(0, side.hand.length, ...h);
          }
          // 軸6: 未来の乱数だけ変える
          { const rs = win._rngState, srs = S.rngState;
            win._rngState = (rs ^ 0x5bd1e995) >>> 0 || 7; S.rngState = win._rngState;
            const x = idsOf(win, actor, ents), t1 = teacherOf(win, actor, ents, blocked);
            r.axis6.n++;
            if (x.ids.join("|") !== base.ids.join("|")) r.axis6.idsDiffer++;
            if (t1.id !== t0.id) { r.axis6.teacherDiffers++; r.examples.push({ axis: 6, seed, turn: S.turn, base: t0.id, x: t1.id }); }
            win._rngState = rs; S.rngState = srs; }
          // 軸9: 相手の伏せた所（山札・手札・サイド）を、別のデッキのカードに入れ替える
          { const keep = { deck: opp.deck, hand: opp.hand, prizes: opp.prizes };
            let k = 0; const take = () => ({ ...otherCards[k++ % otherCards.length] });
            opp.deck = opp.deck.map(take); opp.hand = opp.hand.map(take); opp.prizes = opp.prizes.map((p) => (p ? take() : p));
            const x = idsOf(win, actor, ents), t1 = teacherOf(win, actor, ents, blocked);
            r.axis9.n++;
            if (x.ids.join("|") !== base.ids.join("|")) r.axis9.idsDiffer++;
            if (t1.id !== t0.id) { r.axis9.teacherDiffers++; r.examples.push({ axis: 9, seed, turn: S.turn, base: t0.id, x: t1.id }); }
            opp.deck = keep.deck; opp.hand = keep.hand; opp.prizes = keep.prizes; }
        };
      },
    });
    const plain = playMatch({ ...job, loaded });
    if (res.logHash !== plain.logHash) r.restoredSame = false;
  }
  return r;
}
