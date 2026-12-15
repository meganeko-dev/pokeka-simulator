import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile, validateEffectProgram } from "../src/validator.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const defByName = (n) => seed.definitions.find((d) => d.name === n);
const actionOf = (defName) => {
  const d = defByName(defName);
  return seed.actions.find((a) => a.definitionId === d.definitionId && a.kind === "trainer_effect");
};

// 2026-12-10: プログラムなし9件（placeholder 8件＋アカマツ）の公式照合とAST化。
const TARGETS = [
  ["アカマツ", "SV7-097"],
  ["エネルギーつけかえ", "M5-103"],
  ["夜のタンカ", "SV6a-056"],
  ["ガラスのラッパ", "SV7-089"],
  ["スペシャルレッドカード", "M4-072"], // 公式名（2026-12-11 改名）
  ["ハイダイ", "SV7-099"],
  ["クラッシュハンマー", "M5-104"],
  ["メイのはげまし", "M3-075"],
  ["ともだちてちょう", "SV1S-069"],
];

test("プログラムなし9件: 公式テキストが TCGdex で確定し、出典が残る", () => {
  for (const [name, cardId] of TARGETS) {
    const d = defByName(name);
    assert.ok(d, name);
    assert.equal(d.implementationStatus, "draft", name);
    assert.equal(d.fieldStatus.officialText, "verified-tcgdex", name);
    assert.ok(
      (d.verificationSources || []).some((v) => v.source === "tcgdex" && v.cardId === cardId),
      `${name} の出典 ${cardId}`,
    );
    const a = actionOf(name);
    assert.equal(a.officialTextStatus, "verified-tcgdex", name);
    assert.ok(a.officialText && a.officialText.length > 10, name);
  }
});

test("プログラムなし9件: 全件に効果プログラムがあり、検証を通る", () => {
  for (const [name] of TARGETS) {
    const a = actionOf(name);
    assert.ok(a.effectProgram && Array.isArray(a.effectProgram.steps) && a.effectProgram.steps.length > 0, name);
    const r = validateEffectProgram(a.effectProgram);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r.errors)}`);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("全行動が効果プログラムか継続効果宣言のどちらかを持つ（未作成ゼロ）", () => {
  for (const a of seed.actions) {
    // ふしぎなアメ（2026-12-12）は進化の規則と一体のためエンジン組み込み（effectStatus: engine-builtin-*）とし、
    // その場合は理由を sourceNote に残す。
    if (String(a.effectStatus).startsWith("engine-builtin")) { assert.ok(a.sourceNote && a.sourceNote.includes("エンジン"), a.id); continue; }
    // 2026-12-13 メガルカリオZex対応: 現行AST語彙・エンジンで表せない効果は
    // 無理に空プログラム化せず、未実装として明示する（理由と拡張案は
    // docs/card-collection-mega-lucario-z-2026-12-13.md）。一覧外の未作成は許さない。
    const UNIMPLEMENTED = ["metang#a1", "metagross#a2", "genesect-ex#a2", "brocks-scouting#a1",
      "karate-king-training#a1", "korrinas-seriousness#a1", "fight-arena#a1",
      // 2026-12-13 イワパレス対応（理由と拡張案は docs/card-collection-crustle-2026-12-13.md）
      "dwebble#a1", "crustle#a2", "ogerpon-cornerstone-mask-ex#a1", "ogerpon-cornerstone-mask-ex#a2",
      "jumbo-ice-cream#a1", "tasty-rice-ball#a1", "pokegear-3-0#a1", "xerosics-machinations#a1",
      "lumiose-city#a1", "prism-tower#a1", "spiky-energy#a2",
      // 2026-12-13 フーディン対応（理由と拡張案は docs/card-collection-alakazam-2026-12-13.md）
      "abra#a1", "alakazam#a2", "telepath-psychic-energy#a2", "rich-energy#a2",
      // 2026-12-13 ヤドキング対応（理由と拡張案は docs/card-collection-slowking-2026-12-13.md）
      "slowking#a1", "kyurem#a1", "kyurem#a2", "mew-ex#a1", "annihilape#a2",
      "surfer#a1", "night-academy#a1", "boomerang-energy#a2",
      // 2026-12-13 おまつりおんど対応（理由と拡張案は docs/card-collection-festival-lead-2026-12-13.md）
      "goldeen#a1", "goldeen#a2", "seaking#a1", "dipplin#a1", "thwackey#a1",
      "brave-bangle#a1",
      // 2026-12-13 イルカマンex対応（理由と拡張案は docs/card-collection-palafin-2026-12-13.md）
      "mega-starmie-ex#a2", "psyduck#a1", "maximum-belt#a1", "maxis-passion#a1",
      // 2026-12-13 タケルライコex対応（理由と拡張案は docs/card-collection-raging-bolt-2026-12-13.md）
      "bloodmoon-ursaluna-ex#a1",
      // 2026-12-13 Nのゾロアークex対応（理由と拡張案は docs/card-collection-n-zoroark-2026-12-13.md）
      "ns-zoroark-ex#a2", "ns-zekrom#a1", "pecharunt-ex#a2", "ns-reshiram#a1",
      "ns-darmanitan#a1", "ns-darmanitan#a2", "binding-mochi#a1", "special-vest#a1",
      // 2026-12-13 メガレックウザex対応（理由と拡張案は docs/card-collection-mega-rayquaza-2026-12-13.md）
      "mega-rayquaza-ex#a1", "mega-rayquaza-ex#a2", "reshiram-ex#a2",
      "mortys-conviction#a1",
      // 2026-12-13 フーディン／ヨノワール対応（理由と拡張案は docs/card-collection-alakazam-dusknoir-2026-12-13.md）
      "dusclops#a1", "dusknoir#a1", "neo-upper-energy#a2",
      // 2026-12-14 旧メガルカリオex（闘）対応（理由と拡張案は docs/card-collection-mega-lucario-2026-12-14.md）
      "mega-zygarde-ex#a1", "mega-zygarde-ex#a2", "salvatore#a1",
      "rocky-fighting-energy#a2",
      // 2026-12-14 シロナのガブリアスex対応（理由と拡張案は docs/card-collection-cynthia-garchomp-2026-12-14.md）
      "cynthias-gible#a1", "cynthias-garchomp-ex#a1", "cynthias-garchomp-ex#a2",
      "cynthias-spiritomb#a1", "forest-of-vitality#a1",
      // 2026-12-14 メタグロス／ゲノセクトex対応（理由と拡張案は docs/card-collection-metagross-2026-12-14.md）
      "mega-mawile-ex#a1", "mega-mawile-ex#a2",
      // 2026-12-14 メガドリュウズex／メタング対応（理由と拡張案は docs/card-collection-mega-excadrill-2026-12-14.md）
      "mega-excadrill-ex#a1", "mega-excadrill-ex#a2", "kieran#a1",
      // 2026-12-14 メガフシギバナex／メガメガニウムex対応（理由と拡張案は docs/card-collection-mega-venusaur-2026-12-14.md）
      "meganium#a1", "mega-meganium-ex#a1", "bug-catching-set#a1",
      // 2026-12-14 ゲッコウガex／メガユキメノコex対応（理由と拡張案は docs/card-collection-greninja-2026-12-14.md）
      "mega-froslass-ex#a1", "grand-tree#a1",
      "ignition-energy#a2", "ignition-energy#a3",
      // 2026-12-14 ロケット団のドンカラス対応（理由と拡張案は docs/card-collection-rocket-honchkrow-2026-12-14.md）
      "team-rockets-murkrow#a2", "team-rockets-honchkrow#a1",
      "team-rockets-porygon#a1", "team-rockets-porygon2#a1",
      "team-rockets-articuno#a2", "roto-stick#a1",
      "team-rockets-athena#a1", "team-rockets-apollo#a1",
      "team-rockets-factory#a1", "team-rockets-energy#a2",
      // 2026-12-14 ブリジュラスex対応（理由と拡張案は docs/card-collection-archaludon-2026-12-14.md）
      "duraludon#a2", "fan-rotom#a1",
      // 2026-12-14 ストリンダーバレット対応（理由と拡張案は docs/card-collection-toxtricity-2026-12-14.md）
      "team-rockets-sneasel#a2", "brute-bonnet#a2", "mega-absol-ex#a1", "hassel#a1",
      // 2026-12-14 メガサーナイトex対応（理由と拡張案は docs/card-collection-gardevoir-2026-12-14.md）
      "mega-gardevoir-ex#a2",
      // 2026-12-14 メガミミロップex対応（理由と拡張案は docs/card-collection-lopunny-2026-12-14.md）
      "mega-lopunny-ex#a1", "mega-lopunny-ex#a2", "cacturne#a2",
      // 2026-12-14 ばけがくれ対応（理由と拡張案は docs/card-collection-banette-2026-12-14.md）
      "sinistcha#a2", "spiritomb#a1", "dhelmise#a1", "explorers-guidance#a1",
      // 2026-12-14 メガリザードンXex／Yex対応（理由と拡張案は docs/card-collection-charizard-2026-12-14.md）
      "oricorio-ex#a1",
      // 2026-12-14 オーガポン／オリーヴァ対応（理由と拡張案は docs/card-collection-ogerpon-arboliva-2026-12-14.md）
      "arboliva-ex#a1", "briar#a1",
      // 2026-12-14 ソウブレイズex対応（理由と拡張案は docs/card-collection-ceruledge-2026-12-14.md）
      "ceruledge-ex#a1", "ceruledge-ex#a2",
      // 2026-12-15 メガスターミーex単独デッキ対応（理由と拡張案は docs/card-collection-mega-starmie-2026-12-15.md）
      "nighttime-mine#a1",
      // 2026-12-15 カミツオロチex対応（理由と拡張案は docs/card-collection-hydrapple-2026-12-15.md）
      "hydrapple-ex#a2",
      // 2026-12-15 ヒビキのバクフーン対応（理由と拡張案は docs/card-collection-ethan-typhlosion-2026-12-15.md）
      "ethans-typhlosion#a1", "redeemable-ticket#a1", "mega-sharpedo-ex#a2", "tatsugiri#a1",
      // 2026-12-15 メガシャンデラex対応（理由と拡張案は docs/card-collection-mega-chandelure-2026-12-15.md）
      "mega-chandelure-ex#a2", "chandelure#a2", "legacy-energy#a2",
      // 2026-12-15 ロケット団のミュウツーex対応（理由と拡張案は docs/card-collection-rocket-mewtwo-2026-12-15.md）
      "team-rockets-spidops#a2", "team-rockets-mimikyu#a1",
      "team-rockets-mewtwo-ex#a1", "team-rockets-mewtwo-ex#a2",
      // 2026-12-16 メガヤンマex対応（理由と拡張案は docs/card-collection-mega-yanmega-2026-12-16.md）
      "mega-yanmega-ex#a1", "regigigas#a1", "paldean-tauros#a2", "prism-energy#a2",
      // 2026-12-16 マリィのオーロンゲex対応（理由と拡張案は docs/card-collection-marnie-grimmsnarl-2026-12-16.md）
      "froslass#a1", "spikemuth-gym#a1",
      // 2026-12-16 ブルンゲルex対応（理由と拡張案は docs/card-collection-jellicent-2026-12-16.md）
      "jellicent-ex#a2", "scream-tail-ex#a1", "unown#a1", "mystery-garden#a1",
      // 2026-12-16 カミッチュ／バチンキー対応（理由と拡張案は docs/card-collection-dipplin-thwackey-2026-12-16.md）
      "hand-trimmer#a1",
      // 2026-12-16 ダイゴのメタグロスex対応（理由と拡張案は docs/card-collection-steven-metagross-2026-12-16.md）
      "empoleon-ex#a2",
      // 2026-12-16 ピッピフーディン（しんじゅ型）対応（理由と拡張案は docs/card-collection-alakazam-shinju-2026-12-16.md）
      "genesect#a1", "handy-circulator#a1"];
    if (UNIMPLEMENTED.includes(a.id)) {
      assert.equal(a.effectProgram, null, a.id);
      assert.ok(a.sourceNote && a.sourceNote.includes("未実装"), a.id);
      continue;
    }
    assert.ok(
      a.effectProgram !== null && a.effectProgram !== undefined || Array.isArray(a.continuousEffects),
      `${a.id} にプログラムも継続効果宣言も無い`,
    );
  }
  const placeholders = seed.definitions.filter((d) => d.implementationStatus === "placeholder");
  assert.deepEqual(placeholders.map((d) => d.name), []);
});

test("アカマツ: 2回の探索で異なるタイプを表し、1枚は手札・残りは付着へ", () => {
  const steps = actionOf("アカマツ").effectProgram.steps;
  const searches = steps.filter((s) => s.op === "searchDeck");
  assert.equal(searches.length, 2);
  assert.equal(searches[0].bind, "handCard");
  assert.equal(searches[1].excludeTypesOf, "$handCard");
  assert.ok(steps.some((s) => s.op === "moveCards" && s.cards === "$handCard" && s.to === "hand"));
  assert.ok(steps.some((s) => s.op === "shuffleDeck"));
});

test("使用条件は宣言要件で表されている", () => {
  // スペシャルレッドカード: 相手サイド3枚以下 = not(4枚以上)
  assert.deepEqual(actionOf("スペシャルレッドカード").declaration, {
    kind: "not",
    item: { kind: "countAtLeast", target: { owner: "opponent", selection: "auto", zone: "prizes" }, value: 4 },
  });
  // ハイダイ: 手札2枚を戻せること
  assert.deepEqual(actionOf("ハイダイ").declaration, {
    kind: "countAtLeast",
    target: { owner: "self", selection: "auto", zone: "hand" },
    value: 2,
  });
  // メイのはげまし: 自分のサイドが相手より多い
  assert.equal(actionOf("メイのはげまし").declaration.kind, "countCompare");
  assert.equal(actionOf("メイのはげまし").declaration.comparison, "gt");
  // ガラスのラッパ: 自分の場にテラスタルがいる
  assert.deepEqual(actionOf("ガラスのラッパ").declaration, {
    kind: "exists",
    target: { owner: "self", selection: "auto", zone: "field", filter: { isTerastal: true } },
  });
  // エネルギーつけかえ: 別のポケモンが必要（場に2匹以上）
  assert.equal(actionOf("エネルギーつけかえ").declaration.kind, "countAtLeast");
  assert.equal(actionOf("エネルギーつけかえ").declaration.value, 2);
});

test("ハイダイ／スペシャルレッドカードは山札の下（deckBottom）へ戻す", () => {
  for (const name of ["ハイダイ", "スペシャルレッドカード"]) {
    assert.ok(
      actionOf(name).effectProgram.steps.some((s) => s.op === "moveCards" && s.to === "deckBottom"),
      name,
    );
  }
});

test("v1.2.9: searchDeck.excludeTypesOf はリスト変数以外を拒否する", () => {
  const bad = {
    schemaVersion: 1,
    steps: [
      { op: "chooseNumber", bind: "n", min: 0, max: 2, selectionRequirement: "mandatoryExact", skipIfNoCandidates: false },
      { op: "searchDeck", bind: "found", count: { kind: "upTo", value: 1 }, filter: { category: "energy" }, selectionRequirement: "optional", skipIfNoCandidates: false, excludeTypesOf: "$n" },
    ],
  };
  const r = validateEffectProgram(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "search-deck-exclude-types-of-kind"), JSON.stringify(r.errors));
});

test("v1.2.9: moveCards の未知の行き先は拒否され、deckBottom は受理される", () => {
  const bad = { schemaVersion: 1, steps: [{ op: "moveCards", cards: "$x", to: "sideways" }] };
  const r1 = validateEffectProgram(bad);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.code === "move-cards-to"), JSON.stringify(r1.errors));
  const good = { schemaVersion: 1, steps: [{ op: "moveCards", cards: { owner: "opponent", zone: "hand", selection: "auto" }, to: "deckBottom" }] };
  const r2 = validateEffectProgram(good);
  assert.equal(r2.ok, true, JSON.stringify(r2.errors));
});
