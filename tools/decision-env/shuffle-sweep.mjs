// シャッフルを通らない経路の確認（実際に動かす方。WP-1B B3 の必須確認）。静的な読みは shuffle-paths.mjs。
//
// 山札をサーチする効果プログラム46件を、それぞれ次の選び方で実際に動かし、サーチの手順に来た後に、
// 効果が終わるまでにサーチした側の山札がシャッフルされたかを数える。
//   teacher   教師（今の CPU）の選択のまま
//   minimal   外の方策が、選べる最小を選ぶ（任意の効果は辞退、STOP できるなら何も選ばずに STOP、ほかは教師）
//   emptyDeck 山札を0枚にする（候補0件）
// 盤面は、山札に今のカタログの全定義を1枚ずつ（基本エネルギーは各4枚）入れ、手札・トラッシュ・場にも少し置いたもの。
// 動かせなかった効果（盤面の前提が足りない）は、理由を添えて数える。
import { loadSources, createEngine, runIn } from "../selfplay/engine-host.mjs";
import { WRAPPERS } from "../selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../selfplay/setup.mjs";
import { loadSnapshot } from "./shuffle-paths.mjs";
import { EntityIds } from "./action-candidates.mjs";
import { buildEffectDecision, isPortedEffect } from "./effect-candidates.mjs";

const BASIC = ["基本草エネルギー", "基本炎エネルギー", "基本水エネルギー", "基本雷エネルギー", "基本超エネルギー", "基本闘エネルギー", "基本悪エネルギー", "基本鋼エネルギー"];

function makeBoard(loaded, decks, seed) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: "a", versions: [{ ver: 1, cards: decks[0].cards }] },
    __cpu: { id: "__cpu", name: "b", versions: [{ ver: 1, cards: decks[1].cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = "相手の番"; S.turn = 5; S.you.ownTurns = 2; S.cpu.ownTurns = 3; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  return { win, ctrl, S };
}

export function sweepShuffle({ root, loaded = loadSources(root), decks, seed = 3500 }) {
  const SNAP = loadSnapshot(root);
  const defName = new Map(SNAP.definitions.map((d) => [d.definitionId, d]));
  const actions = SNAP.actions.filter((a) => a.effectProgram && JSON.stringify(a.effectProgram.steps || []).includes('"searchDeck"'));
  const fullDeck = () => {
    const out = [];
    for (const d of SNAP.definitions) out.push({ name: d.name, kind: d.category === "pokemon" ? "pokemon" : d.category === "energy" ? "energy" : "trainer" });
    for (const n of BASIC) for (let i = 0; i < 4; i++) out.push({ name: n, kind: "energy" });
    return out;
  };
  const result = { programs: actions.length, runs: 0, searchReached: 0, shuffledAfter: 0, bypass: [], notRun: [], byMode: {} };
  for (const a of actions) {
    const def = defName.get(a.definitionId);
    for (const mode of ["teacher", "minimal", "emptyDeck"]) {
      const b = makeBoard(loaded, decks, seed);
      const { win, S } = b;
      S.cpu.deck = mode === "emptyDeck" ? [] : fullDeck();
      // 名前で絞り込むポケモンを選ぶ効果（パンクアップの「マリィの」など）: 合うポケモンを自分のベンチに置く
      for (const m of JSON.stringify(a.effectProgram.steps).matchAll(/"nameIncludes":"([^"]+)"/g)) {
        const hit = SNAP.definitions.find((d) => d.category === "pokemon" && d.name.includes(m[1]));
        if (hit && S.cpu.bench.length < 5) S.cpu.bench.push(win.mkPoke(hit.name, 1));
      }
      const ents = new EntityIds();
      let reached = false, shuffled = false, done = false;
      const pm = win.cpuNotePrizeMemo;
      win.cpuNotePrizeMemo = function () { reached = true; shuffled = false; return pm ? pm.apply(this, arguments) : undefined; };
      const sh = win.shuffle;
      win.shuffle = function (arr) { if (reached && arr === win.S.cpu.deck) shuffled = true; return sh.apply(this, arguments); };
      win.__decisionTap = (rec) => {
        if (win.S.matchId === "lookahead" || mode !== "minimal" || !isPortedEffect(rec)) return;
        const d = buildEffectDecision(win, rec, ents, { order: "stable" });
        if (d.autoResolvedReason) return;
        if (d.selectionConstraints.allowDecline) return d.toEngine([d.candidates.find((c) => c.kind === "decline").candidateId]);
        if (d.selectionConstraints.min === 0) return d.toEngine([]);
        return undefined;
      };
      const r = { card: def ? def.name : null, actionId: a.id, mode };
      try {
        const src = S.cpu.active;
        const ctx = { actorKey: "cpu", actionId: a.id, actionName: a.name || (def && def.name), sourcePoke: a.kind === "trainer_effect" ? null : src, targetPoke: S.you.active };
        win.catalogRunProgram(ctx, a.effectProgram.steps, () => { done = true; });
        result.runs++;
        if (!done) { result.notRun.push({ ...r, why: "効果が終わらなかった（止まった）" }); continue; }
        const m = result.byMode[mode] || (result.byMode[mode] = { runs: 0, reached: 0, shuffled: 0 });
        m.runs++;
        if (reached) { result.searchReached++; m.reached++; }
        if (reached && shuffled) { result.shuffledAfter++; m.shuffled++; }
        if (reached && !shuffled) result.bypass.push(r);
        if (!reached) (result.notReached || (result.notReached = [])).push(r);
      } catch (e) {
        result.notRun.push({ ...r, why: String(e && e.message || e).slice(0, 160) });
      }
    }
  }
  return result;
}
