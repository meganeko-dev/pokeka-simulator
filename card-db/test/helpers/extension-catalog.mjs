// エンジン拡張 第1弾のテスト用: まだ main の seed に無いカードを、スナップショットの読み込み直後に足したエンジンを作る。
// seed に同じ id があるときは seed を優先する（収集ブランチを取り込んだ後は、seed の宣言そのものを調べるテストになる）。
import fs from "node:fs";
import vm from "node:vm";
import { loadSources, createEngine } from "../../../tools/selfplay/engine-host.mjs";

export const FIXTURE = JSON.parse(fs.readFileSync(new URL("../fixtures/extension-1.json", import.meta.url), "utf8"));
export const SEED = JSON.parse(fs.readFileSync(new URL("../../seed/decks-3-seed.json", import.meta.url), "utf8"));

const base = loadSources();
const ENERGY = { grass: "基本草エネルギー", fire: "基本炎エネルギー", water: "基本水エネルギー", lightning: "基本雷エネルギー", psychic: "基本超エネルギー", fighting: "基本闘エネルギー", dark: "基本悪エネルギー", metal: "基本鋼エネルギー" };

function loadedWith() {
  const at = base.scripts.length - 3; // js/catalog-snapshot.js の直後（後ろに catalog-engine / cpu-lookahead / cpu-policy の3本）
  const inject = new vm.Script(`(function(){var X=${JSON.stringify({ d: FIXTURE.definitions, a: FIXTURE.actions })},C=window.CATALOG_SNAPSHOT;
    X.d.forEach(function(d){ if(!C.definitions.some(function(y){return y.definitionId===d.definitionId}))C.definitions.push(d); });
    X.a.forEach(function(a){ if(!C.actions.some(function(y){return y.id===a.id}))C.actions.push(a); });})();`);
  return { ...base, scripts: [...base.scripts.slice(0, at), inject, ...base.scripts.slice(at)] };
}
const loaded = loadedWith();

/** you・cpu の場を直接置いた盤面。ポケモンは名前か { n, e:[エネルギー], dmg, tool }。e は "fire" のようなタイプ名か、カード名 */
export function board(you, cpu, { stadium = null, prizes = { you: 6, cpu: 6 }, trash = {}, hand = {}, deck = {}, turn = "you", auto = {} } = {}) {
  const { win, ctrl } = createEngine(loaded);
  const poke = (x) => {
    const o = typeof x === "string" ? { n: x } : x;
    if (!win.CATALOG_DEF_BY_NAME[o.n]) throw new Error("カタログに無い: " + o.n);
    const p = win.mkPoke(o.n, 1);
    (o.e || []).forEach((t) => p.energies.push(win.makeAttachedEnergy({ name: ENERGY[t] || t, kind: "energy" })));
    if (o.dmg) p.dmg = o.dmg;
    if (o.tool) p.tool = { name: o.tool, kind: "trainer" };
    return p;
  };
  const card = (n) => ({ name: n, kind: win.kindOfName(n) });
  const side = ([a, ...b], k) => ({
    active: poke(a), bench: b.map(poke), hand: (hand[k] || []).map(card), deck: (deck[k] || Array(20).fill("基本草エネルギー")).map(card),
    trash: (trash[k] || []).map(card), prizes: Array.from({ length: prizes[k] }, () => card("基本草エネルギー")), ownTurns: 3, supporterUsed: false,
  });
  win.mode = "cpu";
  win.S = {
    you: side(you, "you"), cpu: side(cpu, "cpu"), phase: turn === "you" ? "自分の番" : "相手の番", turn: 6, stadium, stadiumOwner: stadium ? "you" : null,
    koQueue: [], setupComplete: true, over: false, pending: null, pendingSeq: 0, moveHistory: [], turnActions: {}, matchId: "test", matchPhase: "main",
    firstPlayer: "you", attackBanFor: null, autoSides: { you: false, cpu: true, ...auto },
  };
  win.catalogRefreshMaxHp(win.S);
  const S = win.S;
  const attackOf = (p, n) => win.pk(p.name).attacks.find((a) => a.n === n);
  return {
    win, ctrl, S, attackOf,
    drain() { for (let i = 0; i < 300 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } },
    /** you のバトルポケモンのワザのダメージ（相手のバトルポケモンへ） */
    dmg(n) { return win.calcAttackDamage(S.you, S.cpu, attackOf(S.you.active, n)).dmg; },
    est(n) { return win.cpuEstDamage(win.projectView(S, "you"), "you", attackOf(S.you.active, n), S.you.active, S.cpu.active, "active"); },
    log() { return Array.from(win.logLines, (l) => l.text); },
  };
}
