// エンジン拡張 第2弾 2c: スタジアムの効果7つの動き（宣言 → 合法手 → 実行 → CPUの使い方）。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const PSY = "基本超エネルギー", GRASS = "基本草エネルギー";
const ME = ["コライドンex", "マクノシタ"], FOE = ["コライドンex", "マクノシタ"];
const names = (a) => Array.from(a, (c) => c.name);
const at = (stadium, opts = {}, you = ME) => {
  const b = board(you, FOE, { stadium, auto: { you: true }, ...opts });
  const use = (p = "you", extra = { auto: true }) => b.win.applyMove(b.S, { type: "useGrantedAction", player: p, action: "runProgram", targetIdx: -1, ...extra });
  const legal = (p = "you") => b.win.legalMoves(b.S, p).find((m) => m.type === "useGrantedAction");
  const cpuMove = (p = "you") => { const v = b.win.projectView(b.S, p); return b.win.cpuChooseAction(v, b.win.legalMoves(v, p), p, {}); };
  return { ...b, use, legal, cpuMove };
};
const isUse = (m) => !!m && m.type === "useGrantedAction";

test("番ごとに1回だけ使え、相手が出したスタジアムも、自分の番なら使える", () => {
  const b = at("プリズムタワー", { hand: { you: Array(6).fill(GRASS), cpu: Array(4).fill(GRASS) } });
  b.S.stadiumOwner = "cpu";
  assert.equal(b.legal("cpu").legal, false); // 相手の番には使えない
  assert.equal(b.use().ok, true);
  assert.equal(b.use().ok, false);
  b.S.you.ownTurns++;
  assert.equal(b.use().ok, true);
  b.S.phase = "相手の番";
  assert.equal(b.use("cpu").ok, true); // 回数はプレイヤーごと
});

test("プリズムタワー: 手札を2枚トラッシュして1枚引く。手札1枚や山札0枚では使えない", () => {
  const b = at("プリズムタワー", { hand: { you: [GRASS, GRASS, PSY] }, deck: { you: [PSY, "ドロンチ"] } });
  assert.equal(b.use().ok, true);
  assert.equal(b.S.you.trash.length, 2);
  assert.equal(b.S.you.hand.length, 2);
  assert.equal(b.S.you.deck.length, 1);
  assert.equal(at("プリズムタワー", { hand: { you: [GRASS] } }).legal().legal, false);
  assert.equal(at("プリズムタワー", { hand: { you: [GRASS, GRASS] }, deck: { you: [] } }).legal().legal, false);
});

test("夜のアカデミー: 選んだ手札1枚が、次に引くカードになる。CPUは使わない", () => {
  const b = at("夜のアカデミー", { hand: { you: ["ドロンチ"] } });
  assert.ok(!isUse(b.cpuMove()));
  assert.equal(b.use().ok, true);
  assert.equal(b.S.you.hand.length, 0);
  assert.equal(b.S.you.deck.length, 21);
  b.win.drawCards(b.S.you, "自分", 1, "テスト");
  assert.deepEqual(names(b.S.you.hand), ["ドロンチ"]);
});

test("スパイクタウンジム: 「マリィの」ポケモンだけを手札に加える。CPUは山札4枚以上で使う", () => {
  const deck = { you: [GRASS, "ドロンチ", "マリィのギモー", GRASS, "ボスの指令"] };
  const b = at("スパイクタウンジム", { deck });
  assert.ok(isUse(b.cpuMove()));
  assert.equal(b.use().ok, true);
  assert.deepEqual(names(b.S.you.hand), ["マリィのギモー"]);
  assert.equal(b.S.you.deck.length, 4);
  const none = at("スパイクタウンジム", { deck: { you: [GRASS, GRASS, "ドロンチ"] } });
  assert.ok(!isUse(none.cpuMove()));
  assert.equal(none.use().ok, true); // 見つからなくても使える
  assert.equal(none.S.you.hand.length, 0);
});

test("ファイトアリーナ: ルールを持たないポケモンだけを、それぞれ20回復する", () => {
  const b = at("ファイトアリーナ", {}, [{ n: "メガガルーラex", dmg: 50 }, { n: "ドロンチ", dmg: 50 }, { n: "ドロンチ", dmg: 10 }]);
  assert.ok(isUse(b.cpuMove()));
  assert.equal(b.use().ok, true);
  assert.deepEqual([b.S.you.active, ...b.S.you.bench].map((p) => p.dmg), [50, 30, 0]);
  assert.equal(at("ファイトアリーナ", {}, [{ n: "メガガルーラex", dmg: 50 }, "ドロンチ"]).legal().legal, false);
});

test("ミステリーガーデン: エネルギーを1枚トラッシュし、手札が場の超ポケモンの数になるまで引く", () => {
  const psychics = ["ラルトス", "ラルトス", "ラルトス", "マクノシタ"]; // マクノシタは超ではない
  const b = at("ミステリーガーデン", { hand: { you: ["ドロンチ", GRASS] } }, psychics);
  assert.equal(b.win.pk("ラルトス").type, "psychic");
  assert.equal(b.use().ok, true);
  assert.deepEqual(names(b.S.you.trash), [GRASS]);
  assert.equal(b.S.you.hand.length, 3);
  // トラッシュした後に1枚以上引ける場合だけ使える（超3匹なら、手札3枚までは使えて、4枚からは使えない）
  const hand = (n, field = psychics) => at("ミステリーガーデン", { hand: { you: Array(n).fill(GRASS) } }, field);
  const three = hand(3);
  assert.equal(three.use().ok, true);
  assert.equal(three.S.you.hand.length, 3);
  assert.equal(hand(4).legal().legal, false);
  const refused = hand(5);
  assert.equal(refused.use().ok, false);
  assert.equal(refused.S.you.hand.length, 5);
  assert.equal(refused.S.you.trash.length, 0);
  // 超6匹: 手札6枚は使えて、7枚は使えない
  const six = Array(6).fill("ラルトス");
  const ok6 = hand(6, six);
  assert.equal(ok6.use().ok, true);
  assert.equal(ok6.S.you.hand.length, 6);
  assert.equal(hand(7, six).legal().legal, false);
  // 超ポケモンがいない、山札がない
  assert.equal(hand(1, ["マクノシタ"]).legal().legal, false);
  assert.equal(at("ミステリーガーデン", { hand: { you: [GRASS] }, deck: { you: [] } }, psychics).legal().legal, false);
  assert.equal(at("ミステリーガーデン", { hand: { you: ["ドロンチ"] } }, psychics).legal().legal, false);
});

test("ミアレシティ: たねをベンチに出す。CPUはワザを使えないときだけ使い、それで番が終わる", () => {
  const deck = { you: ["ラルトス", "ドロンチ", GRASS, GRASS, GRASS] };
  const b = at("ミアレシティ", { deck });
  const mv = b.cpuMove();
  assert.ok(isUse(mv) && mv.__endTurnAfter === true);
  assert.equal(b.use().ok, true);
  assert.deepEqual(Array.from(b.S.you.bench, (p) => p.name), ["マクノシタ", "ラルトス"]);
  assert.equal(b.S.you.deck.length, 4);
  const ready = at("ミアレシティ", { deck }, [{ n: "マクノシタ", e: Array(4).fill("fighting") }, "リオル"]);
  assert.equal(ready.cpuMove().type, "attack");
  assert.equal(at("ミアレシティ", { deck }, ["コライドンex", ...Array(5).fill("マクノシタ")]).legal().legal, false);
});

test("ミアレシティ: CPUの番は、使った1手のあとに終わる", () => {
  const b = at("ミアレシティ", { turn: "cpu", deck: { cpu: ["ラルトス", "ドロンチ", GRASS, GRASS, GRASS, GRASS] } });
  b.win.cpuRunTurn("cpu", { delay: 0, skipDraw: true, transition: "none", skipOwnTurnIncrement: true });
  b.drain();
  const log = b.log(), i = log.findIndex((t) => t.includes("「ミアレシティ」の効果を使った"));
  assert.ok(i >= 0, log.join("\n"));
  assert.equal(log.filter((t) => t.includes("番が終了")).length, 1);
  assert.ok(!log.slice(i).some((t) => t.includes("のワザ「")));
});

test("ミアレシティ: 人が1枚も選ばなくても、自分の番が終わって相手の番になる", () => {
  const b = at("ミアレシティ", { auto: {}, deck: { you: ["ラルトス", GRASS] } });
  assert.equal(b.use("you", {}).ok, true);
  assert.ok(b.S.pending);
  assert.equal(b.S.phase, "自分の番"); // 選ぶまでは終わらない
  assert.equal(b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [] }).ok, true);
  assert.equal(b.S.phase, "相手の番");
  assert.equal(b.S.you.bench.length, 1);
});

test("ロケット団のファクトリー: この番に手札から「ロケット団」のサポートを使っていたときだけ2枚引く", () => {
  const play = (name) => {
    const b = at("ロケット団のファクトリー", { hand: { you: [name] } });
    assert.equal(b.legal().legal, false);
    assert.equal(b.win.applyMove(b.S, { type: "playTrainer", player: "you", handIndex: 0, cardName: name, auto: true }).ok, true);
    return b;
  };
  const b = play("ロケット団のアテナ");
  assert.equal(b.legal().legal, true);
  assert.equal(b.win.legalMoves(b.win.projectView(b.S, "you"), "you").find((m) => m.type === "useGrantedAction").legal, true);
  assert.ok(isUse(b.cpuMove()));
  const n = b.S.you.hand.length;
  assert.equal(b.use().ok, true);
  assert.equal(b.S.you.hand.length, n + 2);
  b.S.you.ownTurns++;
  assert.equal(b.legal().legal, false); // 前の番に使ったサポートは数えない
  assert.equal(play("リーリエの決心").legal().legal, false);
});

test("CPU: 手札をトラッシュする2枚は、いらないカードや多く引けるときだけ使う", () => {
  const late = (b) => isUse(b.cpuMove());
  const used = (b) => { b.S.you.attachedTurn = true; return b; };
  const junk = used(at("プリズムタワー", { hand: { you: Array(5).fill(PSY) } }, [{ n: "コライドンex", e: Array(4).fill("fighting") }, { n: "マクノシタ", e: Array(4).fill("fighting") }]));
  assert.ok(late(junk));
  const good = used(at("プリズムタワー", { hand: { you: ["ハリテヤマ", "ハリテヤマ"] } }));
  good.S.you.bench[0].enteredTurn = good.S.you.ownTurns; // まだ進化できない
  assert.ok(!late(good));
  const field = ["ラルトス", "ラルトス", "ラルトス", "ラルトス"];
  assert.ok(late(used(at("ミステリーガーデン", { hand: { you: [PSY] } }, field))));
  assert.ok(!late(used(at("ミステリーガーデン", { hand: { you: Array(5).fill(PSY) } }, field))));
});

test("CPU: 自分のデッキに探すポケモンが残っていなければ、スパイクタウンジムとミアレシティを使わない", () => {
  const deck = { you: Array(6).fill(GRASS) };
  const listed = (stadium, list, opts = {}) => {
    const b = at(stadium, { deck, ...opts });
    b.S.prizeInfo = { you: { list, memo: null } };
    return isUse(b.cpuMove());
  };
  // 残っているかは、自分のリストから見えている分を引いて数える。サイドにあるかもしれない分は残っているものとして数える
  assert.equal(listed("スパイクタウンジム", { "マリィのギモー": 1 }), true);
  assert.equal(listed("スパイクタウンジム", { "マリィのギモー": 1 }, { trash: { you: ["マリィのギモー"] } }), false);
  assert.equal(listed("スパイクタウンジム", { "コライドンex": 1, "マクノシタ": 1 }), false);
  assert.equal(listed("ミアレシティ", { "コライドンex": 1, "マクノシタ": 2 }), true);
  assert.equal(listed("ミアレシティ", { "コライドンex": 1, "マクノシタ": 1, "ハリテヤマ": 2 }), false);
});

test("人が手札を選ぶ画面の見出しに、選んだカードの行き先が出る", () => {
  for (const [stadium, words] of [["プリズムタワー", "トラッシュする手札"], ["夜のアカデミー", "山札の上にもどす手札"], ["ミステリーガーデン", "トラッシュするエネルギー"]]) {
    const b = at(stadium, { auto: {}, hand: { you: [GRASS, PSY, GRASS] } }, ["ラルトス", "ラルトス", "ラルトス"]);
    assert.equal(b.use("you", {}).ok, true);
    assert.ok(b.S.pending.catalogLabel.includes(words), b.S.pending.catalogLabel);
  }
});
