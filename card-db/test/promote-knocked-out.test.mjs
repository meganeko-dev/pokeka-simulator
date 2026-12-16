// バトル場とベンチが同時にきぜつしたとき: HPが0のベンチポケモンは、繰り上げの候補にならない。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const PULT = { n: "ドラパルトex", e: ["fire", "psychic"] };
const A = { n: "レシラムex", dmg: 100 }, B = { n: "レシラムex", dmg: 200 };
const drive = (you, foe, player, opts) => {
  const b = board(you, foe, { turn: player, ...opts });
  const m = Array.from(b.win.legalMoves(b.S, player)).find((x) => x.type === "attack" && x.attackName === "ファントムダイブ");
  assert.ok(m?.legal); b.win.applyMove(b.S, { type: "attack", player, attackIndex: m.attackIndex }); b.drain();
  return b;
};
const names = (s) => [s.active?.name, ...s.bench.map((p) => p.name)];
const answer = (b, sel) => { b.win.applyMove(b.S, { type: "resolvePending", player: b.S.pending.responder, selection: sel }); b.drain(); };
const ends = (b) => b.log().filter((l) => /引き分け|勝ち|勝利|敗北/.test(l));

test("自動側の繰り上げ: ベンチの先頭がきぜつしていても、生きているポケモンが出る", () => {
  const b = drive([PULT, "ドロンチ"], [A, B, "メガスターミーex"], "you", { auto: { you: true } });
  assert.deepEqual(names(b.S.cpu), ["メガスターミーex"]);
  assert.equal(b.S.you.prizes.length, 2);
  assert.equal(b.S.cpu.trash.length, 2);
  const log = b.log(), at = (t) => log.findIndex((l) => l.includes(t));
  assert.ok(at("（ベンチ・きぜつチェックポイントで処理）") < at("をバトル場に出した"));
});

test("ベンチが全員同時にきぜつしたら、場に出せずに負ける", () => {
  const b = drive([PULT, "ドロンチ"], [A, B], "you", { auto: { you: true } });
  assert.equal(b.S.cpu.active, null); assert.ok(b.S.over, ends(b).join());
});

test("人がきぜつさせられた側: 繰り上げの候補に、HPが0のポケモンは出ない", () => {
  const b = drive([A, B, "メガスターミーex", "ドロンチ"], [PULT, "ドロンチ"], "cpu");
  assert.equal(b.S.pending.kind, "promote");
  assert.deepEqual(Array.from(b.S.pending.candidates, (c) => c.label.split("（")[0]), ["メガスターミーex", "ドロンチ"]);
  assert.equal(b.S.cpu.prizes.length, 2);
  answer(b, [1]);
  assert.deepEqual(names(b.S.you), ["ドロンチ", "メガスターミーex"]); assert.equal(b.S.pending, null);
});

test("人がきぜつさせた側: サイドを2回選んだ後に、相手が繰り上げ、番が終わる", () => {
  // ワザのダメカンの相手を人が選ぶ
  const b = drive([PULT, "ドロンチ"], [A, B, "メガスターミーex"], "you");
  const kinds = [];
  for (let i = 0; i < 20 && b.S.pending && b.S.pending.responder === "you"; i++) {
    const p = b.S.pending; kinds.push(p.purpose === "catalog:benchKO" ? "benchKO" : p.kind);
    const c = Array.from(p.candidates), hit = c.find((x) => x.label.includes("レシラムex"));
    answer(b, p.kind === "catalogPick" && hit ? [hit.value] : c.slice(0, p.min).map((x) => x.value));
  }
  assert.deepEqual(kinds.slice(-2), ["prize", "benchKO"]);
  assert.equal(b.S.you.prizes.length, 2);
  assert.deepEqual(names(b.S.cpu), ["メガスターミーex"]);
  assert.equal(b.log().filter((l) => l.includes("番は終了する")).length, 1);
});
