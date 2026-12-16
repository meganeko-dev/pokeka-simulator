// エンジン拡張 第3弾 3c: きぜつさせる効果（同時のきぜつ → 条件と予防 → CPU）。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateConditionExpr, validateEffectProgram } from "../src/validator.mjs";

const game = (you, foe, opts = {}) => {
  const b = board(you, foe, { auto: { you: true }, ...opts }), { win, S } = b;
  return {
    ...b,
    attack(n) { const m = win.legalMoves(S, "you").find((x) => x.type === "attack" && x.attackName === n); assert.ok(m?.legal, n); win.applyMove(S, { type: "attack", player: "you", attackIndex: m.attackIndex }); b.drain(); },
    ability(zone = "active", idx = 0) { const m = win.legalMoves(S, "you").find((x) => x.type === "useAbility" && x.legal && x.zone === zone && (x.idx || 0) === idx); assert.ok(m, "特性が使えない"); win.applyMove(S, m); b.drain(); },
    cpuMove() { const v = win.projectView(S, "you"); return win.cpuChooseAction(v, win.legalMoves(v, "you"), "you", {}); },
  };
};
const answer = (b, label) => {
  const p = b.S.pending; assert.ok(p, "選択待ちがない");
  const c = Array.from(p.candidates).find((x) => x.label.includes(label));
  assert.ok(c, `${label} が無い: ${Array.from(p.candidates, (x) => x.label)}`);
  const n = p.min || 1, sel = n > 1 ? Array.from(p.candidates).slice(0, n).map((x) => x.value) : [c.value];
  b.win.applyMove(b.S, { type: "resolvePending", player: p.responder, selection: sel }); b.drain();
};
const APE = { n: "コノヨザル", e: ["fighting", "fighting"] };
const trash = (s) => Array.from(s.trash, (c) => c.name);
const ends = (b) => b.log().filter((l) => /引き分け|勝ち|勝利|敗北/.test(l));

test("同時のきぜつ: 両方がトラッシュされ、両方がサイドを取り、両方が繰り上げる", () => {
  const b = game([APE, "ドロンチ"], [{ n: "メガガルーラex", e: ["fire"] }, "ドロンチ"]);
  b.attack("みちづれファイト");
  assert.equal(b.S.you.active.name, "ドロンチ"); assert.equal(b.S.cpu.active.name, "ドロンチ");
  assert.deepEqual([b.S.you.bench.length, b.S.cpu.bench.length], [0, 0]);
  assert.deepEqual([b.S.you.prizes.length, b.S.cpu.prizes.length], [3, 5]);
  assert.equal(trash(b.S.you).filter((n) => n === "基本闘エネルギー").length, 2);
  assert.ok(trash(b.S.cpu).includes("メガガルーラex") && trash(b.S.cpu).includes("基本炎エネルギー"));
  assert.ok(!b.S.over);
});

test("同時のきぜつの勝敗: 条件が同数なら引き分け、多いほうが勝ち", () => {
  // おたがいに場に出せるポケモンがいない
  let b = game([APE], ["メガガルーラex"]); b.attack("みちづれファイト");
  assert.ok(ends(b).some((l) => l.includes("引き分け")), ends(b).join("\n")); assert.ok(!b.S.over);
  // 自分はサイドを取り切り、相手も取り切る
  b = game([APE, "ドロンチ"], ["メガガルーラex", "ドロンチ"], { prizes: { you: 3, cpu: 1 } }); b.attack("みちづれファイト");
  assert.ok(ends(b).some((l) => l.includes("引き分け")));
  // 自分だけがサイドを取り切る
  b = game([APE, "ドロンチ"], ["メガガルーラex", "ドロンチ"], { prizes: { you: 3, cpu: 2 } }); b.attack("みちづれファイト");
  assert.ok(b.S.over); assert.equal(b.S.winner ?? "自分", "自分");
  // 自分はサイドを取り切り、かつ相手は場に出せない（2）対、自分が場に出せない（1）
  b = game([APE], ["メガガルーラex"], { prizes: { you: 3, cpu: 2 } }); b.attack("みちづれファイト");
  assert.ok(b.S.over); assert.ok(!ends(b).some((l) => l.includes("引き分け")));
});

test("カースドボム: バトル場・ベンチのどこから使っても、どこを狙っても、両方のきぜつが進む", () => {
  for (const [you, zone, at] of [
    [["ヨノワール", "ドロンチ"], "active", "メガガルーラex"], [["ヨノワール", "ドロンチ"], "active", "ドロンチ"],
    [["ドロンチ", "ヨノワール"], "bench", "メガガルーラex"], [["ドロンチ", "ヨノワール"], "bench", "ドロンチ"]]) {
    const b = game(you, [{ n: "メガガルーラex", dmg: 200 }, { n: "ドロンチ" }, "ビクティニ"], { auto: { you: false } });
    b.ability(zone, 0);
    answer(b, at);
    for (let i = 0; i < 6 && b.S.pending; i++) answer(b, "");
    const tag = `${zone}→${at}`;
    assert.equal(b.S.pending, null, tag);
    assert.ok(trash(b.S.you).includes("ヨノワール"), tag);
    assert.ok(trash(b.S.cpu).includes(at), tag);
    assert.deepEqual([b.S.you.prizes.length, b.S.cpu.prizes.length], [at === "ドロンチ" ? 5 : 3, 5], tag);
    assert.equal(b.S.you.active.name, "ドロンチ", tag);
    assert.ok(b.S.cpu.active, tag);
    assert.equal(b.S.phase, "自分の番", tag); // 特性なので番は終わらない
  }
});

test("カースドボム: 相手がきぜつしなくても自分はきぜつする。サマヨールは5個", () => {
  const b = game(["ドロンチ", "サマヨール"], ["メガガルーラex", "ドロンチ"], { auto: { you: false } });
  b.ability("bench", 0); answer(b, "メガガルーラex");
  assert.equal(b.S.cpu.active.dmg, 50); assert.equal(b.S.you.bench.length, 0);
  assert.deepEqual([b.S.you.prizes.length, b.S.cpu.prizes.length], [6, 5]);
});

test("デスピリオド: ダメカンがちょうど6個のときだけきぜつさせる", () => {
  for (const [dmg, ko] of [[50, false], [60, true], [70, false]]) {
    const b = game([{ n: "メガアブソルex", e: ["dark", "dark"] }], [{ n: "メガガルーラex", dmg }, "ドロンチ"]);
    b.attack("デスピリオド");
    assert.equal(trash(b.S.cpu).includes("メガガルーラex"), ko, String(dmg));
    assert.equal(b.S.you.prizes.length, ko ? 3 : 6);
  }
  assert.ok(validateConditionExpr({ kind: "countEquals", count: { kind: "damageCounters", on: "defender" }, value: 6 }, "x").ok);
  assert.ok(!validateConditionExpr({ kind: "countEquals", count: { kind: "damageCounters", on: "defender" } }, "x").ok);
});

test("ワザの効果を受けない相手はきぜつしない。特性のカースドボムは防げない", () => {
  let b = game([APE, "ドロンチ"], [{ n: "メガガルーラex", e: ["ミストエネルギー"] }, "ドロンチ"]);
  b.attack("みちづれファイト");
  assert.equal(b.S.cpu.active.name, "メガガルーラex"); assert.ok(trash(b.S.you).includes("コノヨザル"));
  b = game([{ n: "メガアブソルex", e: ["dark", "dark"] }], [{ n: "メガガルーラex", dmg: 60, e: ["ミストエネルギー"] }, "ドロンチ"]);
  b.attack("デスピリオド"); assert.equal(b.S.cpu.active.name, "メガガルーラex");
  b = game(["ヨノワール", "ドロンチ"], [{ n: "メガガルーラex", dmg: 200, e: ["ミストエネルギー"] }, "ドロンチ"], { auto: { you: false } });
  b.ability(); answer(b, "メガガルーラex"); answer(b, "ドロンチ"); assert.ok(trash(b.S.cpu).includes("メガガルーラex"));
});

test("原因はワザのダメージではない: レガシーエネルギーのサイド減少は働かない", () => {
  const b = game([APE, "ドロンチ"], [{ n: "メガガルーラex", e: ["レガシーエネルギー"] }, "ドロンチ"]);
  b.attack("みちづれファイト"); assert.equal(b.S.you.prizes.length, 3);
});

test("CPU: カースドボムは、とれるサイドが渡すサイド以上で、きぜつさせられるときだけ", () => {
  const uses = (you, foe, o) => { const m = game(you, foe, o).cpuMove(); return !!m && m.type === "useAbility" && m.cardName === "ヨノワール"; };
  assert.equal(uses(["ビクティニ", "ヨノワール"], [{ n: "メガガルーラex", dmg: 200 }, "ドロンチ"]), true);
  assert.equal(uses(["ビクティニ", "ヨノワール"], ["メガガルーラex", { n: "メガスターミーex" }]), false); // 届かない
  assert.equal(uses(["ビクティニ", "ヨノワール"], [{ n: "メガガルーラex", dmg: 200 }], { prizes: { you: 6, cpu: 1 } }), false); // 渡すサイドで負ける
  assert.equal(uses(["ヨノワール"], [{ n: "メガガルーラex", dmg: 200 }, "ドロンチ"]), false); // 場にほかのポケモンがいない
  // 狙うのは、きぜつさせられる中でサイドの多い相手
  const b = game(["ドロンチ", "ヨノワール"], ["ドロンチ", { n: "メガガルーラex", dmg: 200 }]);
  b.ability("bench", 0); assert.ok(trash(b.S.cpu).includes("メガガルーラex"));
});

test("CPU: みちづれファイトとデスピリオドの見積もりと使用", () => {
  const est = (you, foe, n) => game(you, foe).est(n);
  const ABS = { n: "メガアブソルex", e: ["dark", "dark"] };
  assert.equal(est([ABS], [{ n: "メガガルーラex", dmg: 60 }], "デスピリオド"), 240);
  assert.equal(est([ABS], [{ n: "メガガルーラex", dmg: 70 }], "デスピリオド"), 0);
  assert.equal(est([ABS], [{ n: "メガガルーラex", dmg: 60, e: ["ミストエネルギー"] }], "デスピリオド"), 0);
  assert.equal(est([APE, "ドロンチ"], ["メガガルーラex"], "みちづれファイト"), 300);
  assert.equal(est([APE, "ドロンチ"], [{ n: "メガガルーラex", e: ["ミストエネルギー"] }], "みちづれファイト"), 0);
  assert.equal(game([APE, "ビクティニ"], ["メガガルーラex", "ドロンチ"]).cpuMove()?.attackName, "みちづれファイト");
  assert.notEqual(game([APE, "ビクティニ"], [{ n: "メガガルーラex", e: ["ミストエネルギー"] }, "ドロンチ"]).cpuMove()?.attackName, "みちづれファイト");
});

test("人が操作する同時のきぜつ: サイドと繰り上げを順に選ぶと、番が終わる", () => {
  const b = game([APE, "ドロンチ", "ビクティニ"], [{ n: "メガガルーラex" }, "ドロンチ"], { auto: { you: false } });
  b.attack("みちづれファイト");
  const kinds = [];
  for (let i = 0; i < 6 && b.S.pending && b.S.pending.responder === "you" && b.S.you.active?.name !== "ビクティニ" || (b.S.pending?.kind === "prize" && i < 6); i++) { kinds.push(b.S.pending.kind); answer(b, b.S.pending.kind === "promote" ? "ビクティニ" : ""); }
  assert.deepEqual(kinds, ["promote", "prize"]);
  assert.equal(b.S.you.active.name, "ビクティニ");
  assert.equal(b.S.you.prizes.length, 3); assert.equal(b.S.cpu.active.name, "ドロンチ");
  assert.ok(b.log().some((l) => l.includes("番は終了する")));
});

test("検証器: knockOut の対象は toPokemon か、バトル場の target のどちらか1つ", () => {
  const ok = (step) => validateEffectProgram({ schemaVersion: 1, steps: [step] }, "p").errors.length === 0;
  const target = { min: 1, max: 1, owner: "opponent", selection: "auto", zone: "active" };
  assert.equal(ok({ op: "knockOut", toPokemon: "$self" }), true);
  assert.equal(ok({ op: "knockOut", target }), true);
  assert.equal(ok({ op: "knockOut" }), false);
  assert.equal(ok({ op: "knockOut", toPokemon: "$self", target }), false);
  assert.equal(ok({ op: "knockOut", target: { ...target, zone: "bench" } }), false);
});
