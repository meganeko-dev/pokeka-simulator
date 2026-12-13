import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile, validateDamageFormula } from "../src/validator.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const defByName = (n) => seed.definitions.find((d) => d.name === n);
const actionByName = (defName, actName) =>
  seed.actions.find((a) => a.definitionId === defByName(defName).definitionId && a.name === actName);

test("seed全体（84種）がバリデータを通過する", () => {
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("種数の内訳が棚卸しと一致する（ポケモン37／トレーナーズ39／エネルギー8）", () => {
  // ポケモンは当初の26種に、課題9（2026-12-10）で進化連鎖用に追加した
  // ヤヤコマ／ヒノヤコマの2種を加えた28種。
  // 2026-12-12 の環境上位デッキ（ドラパルトex最新型）対応で、ポケモン4種
  // （アチャモ／ワカシャモ／バシャーモex／イーユイ）とトレーナーズ4種
  // （ふしぎなアメ／シークレットボックス／リーリエのしんじゅ／ジャミングタワー）を加えた。
  // 同日のメガルカリオex対応で、ポケモン5種（リオル／メガルカリオex／ソルロック／ルナトーン／メレシー）と
  // トレーナーズ8種（ファイトゴング／パワープロテイン／ヒーローマント／ギリー／ミツルの思いやり／
  // グラビティーマウンテン／伝説の溶岩洞（左）／伝説の溶岩洞（右））を加えた。
  assert.equal(seed.definitions.length, 84);
  assert.equal(seed.definitions.filter((d) => d.category === "pokemon").length, 37);
  assert.equal(seed.definitions.filter((d) => d.category === "trainer").length, 39);
  assert.equal(seed.definitions.filter((d) => d.category === "energy").length, 8);
});

test("D1: ダメージ変動式が formula で記録され、customHandler は無い", () => {
  const formulas = seed.actions.filter((a) => a.damage?.formula);
  // 当初の4件に、AST化ラウンド（2026-12-08）で式化した2件
  // （フルムーンロンド、とうしのつばさ）を加えた6件。
  // 課題9（2026-12-10）でヤヤコマ「ふいをつく」（coinFlipTimes flips 1）を加え7件。
  // コライドンex MC版是正（2026-12-12）で「ひひいろのキバ」（addIfCondition）を加え8件。
  // 2026-12-12 にワカシャモ「にどげり」（coinFlipTimes）とイーユイ「グラウンドメルト」（addIfCondition）を加え10件。
  // 同日のメガルカリオex対応でメレシー「カウンタージュエル」（addIfCondition）を加え11件。
  assert.equal(formulas.length, 11);
  assert.equal(seed.actions.some((a) => a.customHandler), false);
  assert.deepEqual(actionByName("カプ・コケコex", "サンダーコネクト").damage, {
    base: 60,
    formula: { op: "addPerCount", per: 20, count: { kind: "pokemonInZone", side: "self", zone: "bench" } },
  });
  assert.equal(actionByName("オーガポンex（みどりのめん）", "まんようしぐれ").damage.formula.count.kind, "attachedEnergyOnActive");
  assert.equal(actionByName("メガガルーラex", "マシンガンコンボ").damage.formula.op, "coinFlipUntilTails");
  assert.deepEqual(actionByName("イルカマン", "ダブルアタック").damage, {
    base: 0,
    formula: { op: "coinFlipTimes", flips: 2, perHeads: 90 },
  });
  // AST化ラウンドで追加した式（v1.2.5）
  assert.deepEqual(actionByName("リーリエのピッピex", "フルムーンロンド").damage.formula, {
    op: "addPerCount", per: 20, count: { kind: "pokemonInZone", side: "both", zone: "bench" },
  });
  assert.equal(actionByName("ファイヤー", "とうしのつばさ").damage.formula.op, "addIfCondition");
  assert.equal(actionByName("ファイヤー", "とうしのつばさ").damage.formula.amount, 90);
});

test("damage.formula の不正な語彙は拒否される", () => {
  assert.equal(validateDamageFormula({ op: "multiply", per: 2 }).ok, false);
  assert.equal(validateDamageFormula({ op: "addPerCount", per: 20, count: { kind: "handSize", side: "self" } }).ok, false);
  assert.equal(validateDamageFormula({ op: "addPerCount", per: -5, count: { kind: "pokemonInZone", side: "self", zone: "bench" } }).ok, false);
  assert.equal(validateDamageFormula({ op: "coinFlipUntilTails" }).ok, false);
  assert.equal(validateDamageFormula({ op: "coinFlipTimes", flips: 2, perHeads: 90 }).ok, true);
  assert.equal(validateDamageFormula({ op: "coinFlipTimes", flips: 0, perHeads: 90 }).ok, false);
  assert.equal(validateDamageFormula({ op: "coinFlipTimes", flips: 2 }).ok, false);
  assert.equal(validateDamageFormula(null).ok, true);
});

test("ドロンチには決定済みの stage／evolvesFrom が反映されている", () => {
  const d = defByName("ドロンチ");
  assert.equal(d.stage, "stage1");
  assert.equal(d.evolvesFrom, "ドラメシヤ");
  assert.equal(d.isBasicPokemon, false);
});

test("ファイアローexの仮置きは課題9で解消（ヒノヤコマ定義が追加され進化可能に）", () => {
  // 2026-12-06決定の「進化不能の仮置き」は、2026-12-10 課題9で
  // ヒノヤコマ（M6-061）／ヤヤコマ（M6-060）の定義追加により解消した。
  const d = defByName("ファイアローex");
  assert.equal(d.stage, "stage2");
  assert.equal(d.evolvesFrom, "ヒノヤコマ");
  const der = defByName("ヒノヤコマ");
  assert.ok(der, "ヒノヤコマ定義が存在する");
  assert.equal(der.stage, "stage1");
  assert.equal(der.evolvesFrom, "ヤヤコマ");
});

test("D2: にげるコストは原則0（無し）だったが、すべて公式値で照合済みになっている", () => {
  const exceptions = { "メガガルーラex": 3, "オーガポンex（みどりのめん）": 1, "ラティアスex": 2, "ナミイルカ": 1, "イルカマンex": 2, "イルカマン（変化）": 1, "イルカマン": 2, "ニャースex": 1, "タケルライコex": 3, "キチキギスex": 1, "パオジアン": 1, "テツノイサハex": 1, "ノココッチ": 3, "ドロンチ": 1, "ドラメシヤ": 1, "ドラパルトex": 1, "マシマシラ": 1, "ファイヤー": 1, "モモワロウ": 1, "コライドンex": 2 };
  // 課題9（2026-12-10）で追加した2種は、最初から公式値で登録したため
  // fieldStatus は confirmed-tcgdex（D2例外の扱いとは区別する）。
  // 2026-12-12 追加分も最初から公式値（バシャーモexは販売店2件の一致）で登録した。
  const officialNew = { "ヤヤコマ": 1, "ヒノヤコマ": 0, "アチャモ": 1, "ワカシャモ": 2, "イーユイ": 1, "バシャーモex": 2, "リオル": 2, "メガルカリオex": 2, "ソルロック": 1, "ルナトーン": 1, "メレシー": 1 };
  // 2026-12-13: D2 で「未記録＝0」だった6種を照合した（G-L09 の前提。docs/p3-01-review-2026-12-13.md）。
  // いどのめんとピッピexは公式で1（0から是正）。カプ・コケコexは SVM 046/175 版（にげる0）で、SV3a 版とは別のカード。
  const verified1213 = {
    "オーガポンex（いどのめん）": [1, "confirmed-official"], "リーリエのピッピex": [1, "confirmed-official"],
    "カプ・コケコex": [0, "confirmed-official"], "スボミー": [0, "confirmed-official"],
    "ファイアローex": [0, "confirmed-tcgdex"], "ノコッチ": [0, "confirmed-tcgdex"],
  };
  for (const d of seed.definitions.filter((x) => x.category === "pokemon")) {
    assert.notEqual(d.fieldStatus.retreatCost, "user-decision-d2", `${d.name} のにげるコストが未照合のまま`);
    if (d.name in verified1213) {
      assert.equal(d.retreatCost, verified1213[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, verified1213[d.name][1], d.name);
    } else if (d.name in officialNew) {
      assert.equal(d.retreatCost, officialNew[d.name], d.name);
      assert.ok(["confirmed-tcgdex", "confirmed-secondary-2sources"].includes(d.fieldStatus.retreatCost), d.name);
    } else if (d.name in exceptions) {
      assert.equal(d.retreatCost, exceptions[d.name], d.name);
      assert.equal(d.fieldStatus.retreatCost, "confirmed-official-d2-exception", d.name);
    } else {
      assert.fail(`${d.name} は照合の一覧にない（新しいポケモンは公式値で登録し、ここに足す）`);
    }
  }
});

test("公式照合（2026-12-08追補）: イルカマンexとイルカマン（変化）は公式値に修正されている", () => {
  // イルカマンex: ヒーロープレス（水×3／250）→ ギガインパクト（水×1／250、次番ワザ不可）
  assert.equal(actionByName("イルカマンex", "ヒーロープレス"), undefined);
  const giga = actionByName("イルカマンex", "ギガインパクト");
  assert.equal(giga.damage.base, 250);
  assert.deepEqual(giga.costs[0].energy.types, ["water"]);
  assert.equal(giga.officialTextStatus, "verified-tcgdex");
  assert.ok(giga.officialText.includes("次の自分の番、このポケモンはワザが使えない"));
  assert.equal(giga.additionalEffectStatus, "confirmed-tcgdex-ast-created");
  assert.equal(defByName("イルカマンex").retreatCost, 2);
  assert.ok(defByName("イルカマンex").verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "SV6-036"));
  // イルカマン（変化）: アクアジェット（水×2／70）→ スプラッシュ（水＋無色／30、追加効果なし）
  assert.equal(actionByName("イルカマン（変化）", "アクアジェット"), undefined);
  const splash = actionByName("イルカマン（変化）", "スプラッシュ");
  assert.equal(splash.damage.base, 30);
  assert.deepEqual(splash.costs[0].energy.types, ["water", "colorless"]);
  assert.equal(splash.officialTextStatus, "verified-tcgdex");
  assert.equal(splash.additionalEffectStatus, "confirmed-none-tcgdex");
  assert.equal(defByName("イルカマン（変化）").retreatCost, 1);
  assert.ok(defByName("イルカマン（変化）").verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "SV6-035"));
});

test("公式照合（2026-12-08追補）: 無印イルカマンは SV5K-023 の公式値に修正されている", () => {
  // ジェットパンチ（水×2／80）に一致する公式版はなく、SV5K-023 の2ワザに置き換え
  assert.equal(actionByName("イルカマン", "ジェットパンチ"), undefined);
  const vanguard = actionByName("イルカマン", "ヴァンガードパンチ");
  assert.equal(vanguard.damage.base, 130);
  assert.deepEqual(vanguard.costs[0].energy.types, ["water"]);
  assert.equal(vanguard.officialTextStatus, "verified-tcgdex");
  assert.ok(vanguard.officialText.includes("のっているダメカンの数×10ダメージ"));
  assert.equal(vanguard.additionalEffectStatus, "confirmed-tcgdex-ast-created");
  const dbl = actionByName("イルカマン", "ダブルアタック");
  assert.deepEqual(dbl.costs[0].energy.types, ["water", "colorless", "colorless"]);
  assert.equal(dbl.officialTextStatus, "verified-tcgdex");
  assert.equal(dbl.additionalEffectStatus, "confirmed-none-tcgdex");
  const d = defByName("イルカマン");
  assert.equal(d.hp, 150);
  assert.equal(d.retreatCost, 2);
  assert.equal(d.fieldStatus.retreatCost, "confirmed-official-d2-exception");
  assert.equal(d.fieldStatus.ability, "confirmed-none-tcgdex");
  assert.ok(d.verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "SV5K-023"));
  assert.deepEqual(d.actions, ["palafin#a1", "palafin#a2"]);
});

test("D6: バブル水エネルギーは特殊エネルギーとして energy_effect を持つ", () => {
  const d = defByName("バブル水エネルギー");
  assert.equal(d.subCategory, "特殊エネルギー");
  assert.equal(seed.actions.filter((a) => a.definitionId === d.definitionId && a.kind === "energy_effect").length, 1);
});

test("未確認項目は fieldStatus に残り、推測で埋められていない", () => {
  const stillUnconfirmed = [];
  for (const name of stillUnconfirmed) {
    const d = defByName(name);
    assert.equal(d.resistance, null, name);
    assert.equal(d.fieldStatus.resistance, "unconfirmed", name);
  }
});

test("公式照合（2026-12-08）: 抵抗力は22種で確定し、マシマシラは値を持つ", () => {
  const poke = seed.definitions.filter((x) => x.category === "pokemon");
  // 当初26種全種に、課題9で追加した2種（どちらも抵抗力 闘-30 で確定）を加え28種。
  // 2026-12-12 追加の4種（いずれも抵抗力なしで確定）を加え32種。
  // 同日のメガルカリオex対応の5種（いずれも抵抗力なし）を加え37種。
  assert.equal(poke.filter((d) => d.fieldStatus.resistance !== "unconfirmed").length, 37);
  assert.deepEqual(defByName("マシマシラ").resistance, { type: "fighting", amount: -30 });
  for (const d of poke.filter((x) => x.fieldStatus.resistance.startsWith("confirmed-none"))) {
    assert.equal(d.resistance, null, d.name);
  }
});

test("公式照合（2026-12-08）: 特性の帰属と追加が反映されている", () => {
  // ていさつしれいはドロンチの特性であり、ドラパルトexは特性なし
  assert.equal(actionByName("ドロンチ", "ていさつしれい").officialTextStatus, "verified-tcgdex");
  const dragapult = defByName("ドラパルトex");
  assert.equal(seed.actions.some((a) => a.definitionId === dragapult.definitionId && a.kind === "ability"), false);
  assert.equal(dragapult.fieldStatus.ability, "confirmed-none-tcgdex");
  // 未記録だった特性がテキスト付きで追加され、AST化ラウンド（2026-12-08）で
  // effectProgram 化または継続効果の宣言化まで進んでいる
  for (const [defName, abilityName] of [
    ["ニャースex", "おくのてキャッチ"],
    ["テツノイサハex", "ラピッドバーニア"],
    ["イルカマンex", "マイティソウル"],
  ]) {
    const a = actionByName(defName, abilityName);
    assert.ok(a, `${defName}/${abilityName}`);
    assert.ok(a.officialText && a.officialText.length > 0, abilityName);
    assert.equal(a.effectStatus, "draft", abilityName);
    assert.ok(a.effectProgram !== null || Array.isArray(a.continuousEffects), abilityName);
  }
});

test("公式照合（2026-12-08）: トレーナーズ分類・文面とバブル水エネルギーが確定している", () => {
  assert.equal(defByName("カウンターキャッチャー").subCategory, "グッズ");
  assert.equal(defByName("ロケット団の監視塔").subCategory, "スタジアム");
  assert.equal(defByName("危ない廃墟").subCategory, "スタジアム");
  for (const n of ["カウンターキャッチャー", "ロケット団の監視塔", "危ない廃墟", "暗号マニアの解読"]) {
    assert.notEqual(defByName(n).fieldStatus.officialText, "unconfirmed", n);
  }
  const bubble = defByName("バブル水エネルギー");
  assert.equal(bubble.fieldStatus.energyEffect, "confirmed-tcgdex");
  const bubbleAction = seed.actions.find((a) => a.definitionId === bubble.definitionId && a.kind === "energy_effect");
  assert.ok(bubbleAction.officialText.includes("特殊状態にならず"));
});

test("公式照合（2026-12-08）: 確定した定義には出典（verificationSources）が残る", () => {
  const withSources = seed.definitions.filter((d) => Array.isArray(d.verificationSources) && d.verificationSources.length > 0);
  // 2026-12-10 のプログラムなし9件の特定で 34 → 43 に増えた。
  // 課題9（2026-12-10）でヤヤコマ／ヒノヤコマ（出典つき）を加え 45。
  // 2026-12-11 にアンフェアスタンプ（SV5a-053）を公式照合し 46。
  // 2026-12-12 にポケモンいれかえ（M2-102）を公式照合し 47。
  // 2026-12-12 に大漁ネット（M4-073、旧名グレートキャッチャーネット）を公式照合し 48。
  // 2026-12-12 に環境上位デッキ対応の8種（いずれも出典つき）を加え 56。
  // 同日のメガルカリオex対応の13種（出典つき）を加え 69。
  assert.equal(withSources.length, 69);
  for (const d of withSources) {
    // 販売店の記載（shop-*）は、公式ページにテキストが無いカードの補助出典としてだけ認め、
    // その場合も公式カード検索の出典を併記する（バシャーモex）。
    const hasPrimary = d.verificationSources.some((v) => ["official-card-db", "tcgdex"].includes(v.source));
    assert.ok(hasPrimary, d.name);
    for (const v of d.verificationSources) {
      if (String(v.source).startsWith("shop-")) { assert.ok(v.url, d.name); continue; }
      assert.ok(["official-card-db", "tcgdex"].includes(v.source), d.name);
      assert.ok(v.cardId && v.url, d.name);
    }
  }
});

test("公式照合（2026-12-08追補）: ファイアローexは公式値（M6-062）に修正されている", () => {
  const d = defByName("ファイアローex");
  assert.equal(d.hp, 280);
  assert.deepEqual(d.resistance, { type: "fighting", amount: -30 });
  assert.equal(d.fieldStatus.resistance, "confirmed-tcgdex");
  assert.equal(d.fieldStatus.ability, "confirmed-tcgdex");
  assert.equal(d.retreatCost, 0);
  // 公式には存在しないワザ「ツメできりさく」は無く、ワザは「かぎづめハント」1件のみ
  assert.equal(actionByName("ファイアローex", "ツメできりさく"), undefined);
  const claw = actionByName("ファイアローex", "かぎづめハント");
  assert.equal(claw.damage.base, 150);
  assert.deepEqual(claw.costs[0].energy.types, ["colorless", "colorless"]);
  assert.equal(claw.officialTextStatus, "verified-tcgdex");
  assert.ok(claw.officialText.includes("2枚まで選び、手札に加える"));
  // 特性「エキサイトダイブ」はテキスト確認済みで、AST化ラウンド（2026-12-08）で AST 化済み
  const dive = actionByName("ファイアローex", "エキサイトダイブ");
  assert.equal(dive.officialTextStatus, "verified-tcgdex");
  assert.equal(dive.effectStatus, "draft");
  assert.ok(dive.effectProgram !== null);
  assert.ok(dive.officialText.includes("ベンチに出す"));
});

test("公式照合（2026-12-08追補）: ケイコウオはナミイルカ（SV6-034・アクアスラッシュ）に置き換えられている", () => {
  // 誤りだったケイコウオ定義は無く、ナミイルカが公式値で存在する
  assert.equal(defByName("ケイコウオ"), undefined);
  const d = defByName("ナミイルカ");
  assert.ok(d);
  assert.equal(d.hp, 70);
  assert.equal(d.stage, "basic");
  assert.equal(d.isBasicPokemon, true);
  assert.deepEqual(d.types, ["water"]);
  assert.deepEqual(d.weakness, { type: "lightning", modifier: "x2" });
  assert.equal(d.resistance, null);
  assert.equal(d.fieldStatus.resistance, "confirmed-none-tcgdex");
  assert.equal(d.retreatCost, 1);
  assert.equal(d.fieldStatus.retreatCost, "confirmed-official-d2-exception");
  assert.equal(d.fieldStatus.ability, "confirmed-none-tcgdex");
  assert.ok(d.verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "SV6-034"));
  // ワザはアクアスラッシュ（水／30、追加効果テキスト確認済み・AST化は残課題）
  assert.equal(actionByName("ナミイルカ", "たいあたり"), undefined);
  const aqua = actionByName("ナミイルカ", "アクアスラッシュ");
  assert.equal(aqua.damage.base, 30);
  assert.deepEqual(aqua.costs[0].energy.types, ["water"]);
  assert.equal(aqua.officialTextStatus, "verified-tcgdex");
  assert.ok(aqua.officialText.includes("次の自分の番、このポケモンはワザが使えない"));
  assert.equal(aqua.additionalEffectStatus, "confirmed-tcgdex-ast-created");
  // イルカマン系統の進化元はすべてナミイルカ
  for (const n of ["イルカマン（変化）", "イルカマン", "イルカマンex"]) {
    assert.equal(defByName(n).evolvesFrom, "ナミイルカ", n);
  }
});

test("公式照合（特定ラウンド2）: ニャースexは M3-061 の公式値に修正されている", () => {
  assert.equal(actionByName("ニャースex", "とっしん"), undefined);
  assert.equal(actionByName("ニャースex", "ねこのて"), undefined);
  const tail = actionByName("ニャースex", "しっぽをまく");
  assert.equal(tail.damage.base, 60);
  assert.deepEqual(tail.costs[0].energy.types, ["colorless", "colorless", "colorless"]);
  assert.equal(tail.officialTextStatus, "verified-tcgdex");
  assert.ok(tail.officialText.includes("手札にもどす"));
  assert.equal(defByName("ニャースex").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: タケルライコexは SV5K-053 の公式値に修正されている", () => {
  assert.equal(actionByName("タケルライコex", "きょえんのつばさ"), undefined);
  assert.equal(actionByName("タケルライコex", "バーストロアー"), undefined);
  const roar = actionByName("タケルライコex", "はじけるほうこう");
  assert.equal(roar.officialTextStatus, "verified-tcgdex");
  assert.ok(roar.officialText.includes("山札を6枚引く"));
  const thunder = actionByName("タケルライコex", "きょくらいごう");
  assert.deepEqual(thunder.costs[0].energy.types, ["lightning", "fighting"]);
  // ダメージは解決時の選択（トラッシュした基本エネルギーの枚数×70）で決まるため、
  // AST化ラウンド（2026-12-08）で damage.base は 0 とし、全量を effectProgram で表す。
  assert.equal(thunder.damage.base, 0);
  assert.equal(thunder.damage.formula, null);
  assert.ok(thunder.effectProgram.steps.some((s) => s.op === "damage" && s.amount?.kind === "perBoundVariable"));
  assert.ok(thunder.officialText.includes("その枚数×70ダメージ"));
  assert.equal(defByName("タケルライコex").retreatCost, 3);
});

test("公式照合（特定ラウンド2）: キチキギスexのワザは「クルーエルアロー」に修正されている", () => {
  assert.equal(actionByName("キチキギスex", "くるいえぐる"), undefined);
  const arrow = actionByName("キチキギスex", "クルーエルアロー");
  assert.equal(arrow.damage.base, 100);
  assert.deepEqual(arrow.costs[0].energy.types, ["colorless", "colorless", "colorless"]);
  assert.equal(arrow.officialTextStatus, "verified-tcgdex");
  assert.ok(arrow.officialText.includes("相手のポケモン1匹に、100ダメージ"));
  assert.equal(defByName("キチキギスex").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: パオジアンは SV8-032 の公式値に修正されている", () => {
  assert.equal(actionByName("パオジアン", "わざわいのつるぎ"), undefined);
  assert.equal(actionByName("パオジアン", "ゆきにしずめる").officialTextStatus, "verified-tcgdex");
  assert.equal(actionByName("パオジアン", "つららおとし"), undefined);
  const loop = actionByName("パオジアン", "アイシクルループ");
  assert.equal(loop.damage.base, 120);
  assert.deepEqual(loop.costs[0].energy.types, ["water", "water", "colorless"]);
  assert.equal(defByName("パオジアン").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: テツノイサハexのワザは「プリズムエッジ」1件に修正されている", () => {
  assert.equal(actionByName("テツノイサハex", "ベジテーションチャージ"), undefined);
  assert.equal(actionByName("テツノイサハex", "ブレードスプリント"), undefined);
  const edge = actionByName("テツノイサハex", "プリズムエッジ");
  assert.equal(edge.damage.base, 180);
  assert.deepEqual(edge.costs[0].energy.types, ["grass", "grass", "colorless"]);
  assert.equal(edge.officialTextStatus, "verified-tcgdex");
  assert.equal(defByName("テツノイサハex").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: ノコッチ系統は SV5K-056/057 の公式値に修正されている", () => {
  assert.equal(defByName("ノココッチ（進化）"), undefined);
  const dun = defByName("ノコッチ");
  assert.equal(dun.hp, 60);
  assert.equal(dun.fieldStatus.resistance, "confirmed-none-tcgdex");
  assert.equal(actionByName("ノコッチ", "ころがる"), undefined);
  assert.equal(actionByName("ノコッチ", "かじる").damage.base, 10);
  assert.equal(actionByName("ノコッチ", "あなをほる").damage.base, 30);
  const dud = defByName("ノココッチ");
  assert.equal(dud.hp, 140);
  assert.equal(dud.evolvesFrom, "ノコッチ");
  assert.equal(dud.retreatCost, 3);
  assert.equal(dud.fieldStatus.resistance, "confirmed-none-tcgdex");
  assert.equal(actionByName("ノココッチ", "のしかかり"), undefined);
  assert.equal(actionByName("ノココッチ", "ランドクラッシュ").damage.base, 90);
  assert.equal(actionByName("ノココッチ", "にげあしドロー").officialTextStatus, "verified-tcgdex");
});

test("公式照合（特定ラウンド2）: スボミーのワザは「むずむずかふん」に修正されている", () => {
  assert.equal(actionByName("スボミー", "いたずら"), undefined);
  const itchy = actionByName("スボミー", "むずむずかふん");
  assert.equal(itchy.damage.base, 10);
  assert.deepEqual(itchy.costs, []);
  assert.equal(itchy.officialTextStatus, "verified-tcgdex");
  assert.ok(itchy.officialText.includes("グッズを出して使えない"));
});

test("公式照合（特定ラウンド2）: ドロンチのワザは「リューズヘッド」に修正されている", () => {
  assert.equal(actionByName("ドロンチ", "ひっかく"), undefined);
  const ryu = actionByName("ドロンチ", "リューズヘッド");
  assert.equal(ryu.damage.base, 70);
  assert.deepEqual(ryu.costs[0].energy.types, ["fire", "psychic"]);
  assert.equal(ryu.additionalEffectStatus, "confirmed-none-tcgdex");
  assert.equal(defByName("ドロンチ").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: ドラメシヤのワザは SV6-079 の2件に修正されている", () => {
  assert.equal(actionByName("ドラメシヤ", "たいあたり"), undefined);
  assert.equal(actionByName("ドラメシヤ", "ちょっとうらむ").damage.base, 10);
  const bite = actionByName("ドラメシヤ", "かみつく");
  assert.equal(bite.damage.base, 40);
  assert.deepEqual(bite.costs[0].energy.types, ["fire", "psychic"]);
  assert.equal(defByName("ドラメシヤ").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: ドラパルトexのジェットヘッドは無色コストで確定している", () => {
  const jet = actionByName("ドラパルトex", "ジェットヘッド");
  assert.deepEqual(jet.costs[0].energy.types, ["colorless"]);
  assert.equal(jet.officialTextStatus, "verified-tcgdex");
  assert.equal(jet.additionalEffectStatus, "confirmed-none-tcgdex");
  assert.equal(defByName("ドラパルトex").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: マシマシラのワザは「サイコトリップ」に修正されている", () => {
  assert.equal(actionByName("マシマシラ", "サイコキネシス"), undefined);
  const trip = actionByName("マシマシラ", "サイコトリップ");
  assert.equal(trip.damage.base, 60);
  assert.deepEqual(trip.costs[0].energy.types, ["psychic", "colorless"]);
  assert.ok(trip.officialText.includes("こんらんにする"));
  assert.equal(defByName("マシマシラ").retreatCost, 1);
});

test("公式照合（特定ラウンド2）: ファイヤーは M2-014 の公式値に修正されている", () => {
  const d = defByName("ファイヤー");
  assert.equal(d.fieldStatus.resistance, "confirmed-none-tcgdex");
  assert.equal(d.fieldStatus.stage, "confirmed-tcgdex");
  assert.equal(d.fieldStatus.ability, "confirmed-none-tcgdex");
  assert.equal(d.retreatCost, 1);
  assert.equal(actionByName("ファイヤー", "ほのおのつばさ"), undefined);
  assert.equal(actionByName("ファイヤー", "フレアバーン"), undefined);
  const wing = actionByName("ファイヤー", "とうしのつばさ");
  assert.equal(wing.damage.base, 20);
  assert.deepEqual(wing.costs[0].energy.types, ["fire"]);
  assert.ok(wing.officialText.includes("90ダメージ追加"));
  assert.ok(d.verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "M2-014"));
});

test("公式照合（2026-12-09）: モモワロウは SV8-075（MC-490と同一値）の公式値に修正されている", () => {
  const d = defByName("モモワロウ");
  assert.equal(d.hp, 80);
  assert.equal(d.fieldStatus.resistance, "confirmed-none-tcgdex");
  assert.equal(d.fieldStatus.stage, "confirmed-tcgdex");
  assert.equal(d.fieldStatus.ability, "confirmed-tcgdex");
  assert.equal(d.fieldStatus.attackAdditionalEffects, "confirmed-tcgdex");
  assert.equal(d.retreatCost, 1);
  assert.equal(d.fieldStatus.retreatCost, "confirmed-official-d2-exception");
  assert.equal(actionByName("モモワロウ", "どくしばり"), undefined);
  const chain = actionByName("モモワロウ", "ポイズンチェーン");
  assert.equal(chain.damage.base, 10);
  assert.deepEqual(chain.costs[0].energy.types, ["darkness", "colorless"]);
  assert.ok(chain.officialText.includes("どくにする"));
  assert.ok(chain.officialText.includes("にげられない"));
  assert.equal(chain.additionalEffectStatus, "confirmed-tcgdex-ast-created");
  assert.ok(chain.effectProgram.steps.some((s) => s.op === "applyCondition" && s.condition === "poisoned"));
  const ability = actionByName("モモワロウ", "もうどくしはい");
  assert.equal(ability.officialTextStatus, "verified-tcgdex");
  assert.ok(ability.officialText.includes("5個多くなる"));
  // 2026-12-09 どく実装: v1.2.7 の語彙で継続効果として宣言されている
  assert.ok(Array.isArray(ability.continuousEffects) && ability.continuousEffects.length === 1);
  const ce = ability.continuousEffects[0];
  assert.equal(ce.kind, "modifier");
  assert.equal(ce.sourceZone, "active");
  assert.equal(ce.appliesTo.owner, "opponent");
  assert.equal(ce.appliesTo.filter.hasCondition, "poisoned");
  assert.equal(ce.modify.field, "checkupDamageCounters");
  assert.deepEqual(ce.modify.value, { condition: "poisoned", amount: 5 });
  assert.deepEqual(d.actions, ["pecharunt#a1", "pecharunt#a2"]);
  assert.ok(d.verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "SV8-075"));
});

test("課題9（2026-12-10）: ヤヤコマ／ヒノヤコマ（M6）が追加され、ファイアローexの進化連鎖が定義上で閉じる", () => {
  const fle = defByName("ヤヤコマ");
  const der = defByName("ヒノヤコマ");
  const talon = defByName("ファイアローex");
  // ヤヤコマ（M6-060）: たね・HP60・無色・弱点 雷×2・抵抗力 闘-30・にげる1
  assert.equal(fle.stage, "basic");
  assert.equal(fle.isBasicPokemon, true);
  assert.equal(fle.hp, 60);
  assert.deepEqual(fle.types, ["colorless"]);
  assert.deepEqual(fle.weakness, { type: "lightning", modifier: "x2" });
  assert.deepEqual(fle.resistance, { type: "fighting", amount: -30 });
  assert.equal(fle.retreatCost, 1);
  assert.equal(fle.evolvesFrom, null);
  assert.ok(fle.verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "M6-060"));
  // ヒノヤコマ（M6-061）: 1進化・HP80・にげる0
  assert.equal(der.stage, "stage1");
  assert.equal(der.isBasicPokemon, false);
  assert.equal(der.hp, 80);
  assert.equal(der.retreatCost, 0);
  assert.ok(der.verificationSources.some((v) => v.source === "tcgdex" && v.cardId === "M6-061"));
  // 連鎖: ヤヤコマ → ヒノヤコマ → ファイアローex（evolvesFrom 参照がすべて実在定義に解決する）
  assert.equal(der.evolvesFrom, "ヤヤコマ");
  assert.equal(talon.evolvesFrom, "ヒノヤコマ");
  assert.ok(defByName(der.evolvesFrom));
  assert.ok(defByName(talon.evolvesFrom));
  for (const d of seed.definitions) {
    if (d.category === "pokemon" && d.evolvesFrom) {
      assert.ok(defByName(d.evolvesFrom), `${d.name} の進化元「${d.evolvesFrom}」が定義に存在しない`);
    }
  }
});

test("課題9: ヤヤコマ「ふいをつく」とヒノヤコマ「わしづかみ」の公式値とAST", () => {
  // ふいをつく: 無色1・コインでウラなら失敗 → coinFlipTimes（flips 1・perHeads 30、base 0）
  const fui = actionByName("ヤヤコマ", "ふいをつく");
  assert.equal(fui.officialText, "コインを1回投げウラなら、このワザは失敗。");
  assert.deepEqual(fui.damage, { base: 0, formula: { op: "coinFlipTimes", flips: 1, perHeads: 30 } });
  assert.deepEqual(fui.costs, [{ kind: "energy", energy: { count: 1, types: ["colorless"] } }]);
  // わしづかみ: 無色2・40ダメージ・受けたポケモンは次の相手の番にげられない（AST化済み）
  const washi = actionByName("ヒノヤコマ", "わしづかみ");
  assert.equal(washi.officialText, "次の相手の番、このワザを受けたポケモンは、にげられない。");
  assert.deepEqual(washi.damage, { base: 40, formula: null });
  assert.deepEqual(washi.costs, [{ kind: "energy", energy: { count: 2, types: ["colorless", "colorless"] } }]);
  const mod = washi.effectProgram.steps.find((s) => s.op === "addModifier");
  assert.ok(mod, "わしづかみに addModifier がある");
  assert.equal(mod.effect.kind, "prohibition");
  assert.equal(mod.effect.modify.field, "retreat");
  assert.equal(mod.effect.duration, "untilEndOfOpponentTurn");
});

test("公式照合（2026-12-12）: スイッチは公式名「ポケモンいれかえ」に是正されている", () => {
  assert.equal(defByName("スイッチ"), undefined);
  const d = defByName("ポケモンいれかえ");
  assert.ok(d);
  assert.equal(d.definitionId, "switch");
  assert.equal(d.subCategory, "グッズ");
  assert.ok(d.verificationSources.some((v) => v.source === "official-card-db" && v.cardId === "48508" && v.set === "M2" && v.localId === "102"));
  const a = seed.actions.find((x) => x.id === "switch#a1");
  assert.equal(a.officialText, "自分のバトルポケモンをベンチポケモンと入れ替える。");
  assert.equal(a.officialTextStatus, "verified-official");
});

test("公式照合（2026-12-12）: カプ・コケコexは SVM 046 版（サンダーコネクト雷＋無色）", () => {
  // SV3a-019 版（HP210・リベンジショック／げきでんりゅう）ではない
  const d = defByName("カプ・コケコex");
  assert.equal(d.hp, 200);
  assert.ok(d.verificationSources.some((v) => v.set === "SVM" && v.localId === "046"));
  const a = actionByName("カプ・コケコex", "サンダーコネクト");
  assert.deepEqual(a.costs[0].energy.types, ["lightning", "colorless"]);
  assert.equal(a.costs[0].energy.count, 2);
  assert.equal(a.damage.base, 60);
});

test("公式照合（2026-12-12）: コライドンexは MC 425/742 版（ひひいろのキバ／インパクトブロー）", () => {
  // SV1S-050 版（ディノクライ／ワイルドインパクト）ではない（ユーザー指摘・公式 card/49141）
  const d = defByName("コライドンex");
  assert.equal(d.hp, 230);
  assert.equal(d.isTerastal, true);
  assert.equal(d.retreatCost, 2);
  assert.ok(d.verificationSources.some((v) => v.set === "MC" && v.localId === "425"));
  const fang = actionByName("コライドンex", "ひひいろのキバ");
  assert.deepEqual(fang.costs[0].energy.types, ["fighting", "colorless"]);
  assert.equal(fang.damage.base, 50);
  assert.equal(fang.damage.formula.op, "addIfCondition");
  assert.equal(fang.damage.formula.amount, 120);
  assert.equal(fang.damage.formula.condition.kind, "pokemonKoedOnOpponentPrevTurn");
  assert.equal(fang.damage.formula.condition.cause, "attackDamage");
  const blow = actionByName("コライドンex", "インパクトブロー");
  assert.equal(blow.damage.base, 200);
  assert.deepEqual(blow.costs[0].energy.types, ["fighting", "fighting", "colorless"]);
  assert.equal(blow.effectProgram.steps[0].effect.modify.value.attackName, "インパクトブロー");
});

test("公式照合（2026-12-12）: トウコは進化ポケモンとエネルギーを1枚ずつサーチする（SV11W-085）", () => {
  // 旧プログラム（手札を山札に戻して5枚引く）は別カードの効果だった
  const d = defByName("トウコ");
  assert.equal(d.fieldStatus.officialText, "verified-tcgdex");
  const a = seed.actions.find((x) => x.id === "hilda#a1");
  assert.equal(a.officialTextStatus, "verified-tcgdex");
  assert.equal(a.officialText, "自分の山札から進化ポケモンとエネルギーを1枚ずつ選び、相手に見せて、手札に加える。そして山札を切る。");
  const steps = a.effectProgram.steps;
  assert.deepEqual(steps.map((s) => s.op),
    ["searchDeck", "searchDeck", "revealCards", "revealCards", "moveCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(steps[0].filter, { category: "pokemon", isBasicPokemon: false });
  assert.deepEqual(steps[0].count, { kind: "upTo", value: 1 });
  assert.deepEqual(steps[1].filter, { category: "energy" });
  assert.deepEqual(steps[1].count, { kind: "upTo", value: 1 });
  assert.equal(steps.some((s) => s.op === "draw"), false);
});

test("公式照合（2026-12-12）: ポケパッドはルールを持つポケモン以外を1枚サーチする（M3-070）", () => {
  // 旧フィルタ（たねポケモン限定）は誤り。進化ポケモンも対象
  const a = seed.actions.find((x) => x.id === "poke-pad#a1");
  assert.equal(a.officialTextStatus, "verified-tcgdex");
  assert.equal(a.officialText, "自分の山札からポケモン（「ルールを持つポケモン」をのぞく）を1枚選び、相手に見せて、手札に加える。そして山札を切る。");
  const steps = a.effectProgram.steps;
  assert.deepEqual(steps.map((s) => s.op), ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(steps[0].filter, { category: "pokemon", isPokemonEx: false });
  assert.deepEqual(steps[0].count, { kind: "upTo", value: 1 });
  // 現行カタログでルールを持つポケモンは ex だけであること（isPokemonEx で代用できる前提）
  const ruleLike = seed.definitions.filter((d) => d.category === "pokemon" && /ex$|ex（/.test(d.name));
  assert.ok(ruleLike.every((d) => d.isPokemonEx === true));
});

test("公式照合（2026-12-12）: リーリエの決心は手札をもどして切り、サイド6枚なら8枚・それ以外は6枚引く（M1L-062）", () => {
  const a = seed.actions.find((x) => x.id === "lillies-determination#a1");
  assert.equal(a.officialTextStatus, "verified-tcgdex");
  const steps = a.effectProgram.steps;
  assert.deepEqual(steps.map((s) => s.op), ["moveCards", "shuffleDeck", "if"]);
  assert.deepEqual(steps[0].cards, { owner: "self", zone: "hand", selection: "auto" });
  assert.equal(steps[0].to, "deck");
  assert.equal(steps[2].when.kind, "countAtLeast");
  assert.equal(steps[2].when.target.zone, "prizes");
  assert.equal(steps[2].when.value, 6);
  assert.deepEqual(steps[2].steps, [{ op: "draw", count: { kind: "fixed", value: 8 } }]);
  assert.deepEqual(steps[2].elseSteps, [{ op: "draw", count: { kind: "fixed", value: 6 } }]);
});

test("公式照合（2026-12-12）: グレートキャッチャーネットは大漁ネット（M4-073）に是正", () => {
  // 旧名は実在しないアプリ内表記。definitionId は維持する
  assert.equal(defByName("グレートキャッチャーネット"), undefined);
  const d = defByName("大漁ネット");
  assert.equal(d.definitionId, "great-catch-net");
  assert.equal(d.subCategory, "グッズ");
  assert.deepEqual(d.formerNames, ["グレートキャッチャーネット"]);
  assert.ok(d.verificationSources.some((v) => v.set === "M4" && v.localId === "073"));
  const a = seed.actions.find((x) => x.id === "great-catch-net#a1");
  assert.equal(a.officialText, "自分のトラッシュから水ポケモンと「基本水エネルギー」をそれぞれ3枚まで選び、相手に見せて、山札にもどして切る。");
  const steps = a.effectProgram.steps;
  assert.deepEqual(steps.map((s) => s.op),
    ["chooseCards", "chooseCards", "revealCards", "revealCards", "moveCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(steps[0].from, { owner: "self", zone: "discard" });
  assert.deepEqual(steps[0].filter, { category: "pokemon", types: ["water"] });
  assert.deepEqual(steps[0].count, { kind: "upTo", value: 3 });
  assert.deepEqual(steps[1].filter, { category: "energy", subCategory: "基本エネルギー", types: ["water"] });
  assert.deepEqual(steps[1].count, { kind: "upTo", value: 3 });
  assert.equal(steps[4].to, "deck");
  assert.equal(steps[5].to, "deck");
});

test("公式照合（2026-12-12）: テラスタルは オーガポンex 2種・ドラパルトex・コライドンex の4種", () => {
  const tera = seed.definitions.filter((d) => d.isTerastal === true).map((d) => d.name).sort();
  assert.deepEqual(tera, ["オーガポンex（いどのめん）", "オーガポンex（みどりのめん）", "コライドンex", "ドラパルトex"].sort());
});

test("レギュレーションマーク: 基本エネルギー以外の全定義に regulationMarks を持ち、未確認は理由つき", () => {
  for (const def of seed.definitions) {
    if (def.subCategory === "基本エネルギー") { assert.equal(def.regulationMarks, undefined, def.name); continue; }
    assert.ok(Array.isArray(def.regulationMarks), `${def.name} に regulationMarks がない`);
    if (def.regulationMarks.length === 0) assert.ok(def.regulationMarksNote && /未確認/.test(def.regulationMarksNote), def.name);
  }
  const byName = Object.fromEntries(seed.definitions.map((d) => [d.name, d.regulationMarks]));
  assert.deepEqual(byName["ドラパルトex"], ["H"]);
  assert.deepEqual(byName["カウンターキャッチャー"], ["G"]);
  assert.ok(byName["ハイパーボール"].includes("I"));
  assert.deepEqual(byName["カプ・コケコex"], []);
});
