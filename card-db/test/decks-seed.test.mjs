import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile, validateDamageFormula } from "../src/validator.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const defByName = (n) => seed.definitions.find((d) => d.name === n);
const actionByName = (defName, actName) =>
  seed.actions.find((a) => a.definitionId === defByName(defName).definitionId && a.name === actName);

test("seed全体（322種）がバリデータを通過する", () => {
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("種数の内訳が棚卸しと一致する（ポケモン116／トレーナーズ83／エネルギー18）", () => {
  // ポケモンは当初の26種に、課題9（2026-12-10）で進化連鎖用に追加した
  // ヤヤコマ／ヒノヤコマの2種を加えた28種。
  // 2026-12-12 の環境上位デッキ（ドラパルトex最新型）対応で、ポケモン4種
  // （アチャモ／ワカシャモ／バシャーモex／イーユイ）とトレーナーズ4種
  // （ふしぎなアメ／シークレットボックス／リーリエのしんじゅ／ジャミングタワー）を加えた。
  // 同日のメガルカリオex対応で、ポケモン5種（リオル／メガルカリオex／ソルロック／ルナトーン／メレシー）と
  // トレーナーズ8種（ファイトゴング／パワープロテイン／ヒーローマント／ギリー／ミツルの思いやり／
  // グラビティーマウンテン／伝説の溶岩洞（左）／伝説の溶岩洞（右））を加えた。
  // 2026-12-13 のメガルカリオZex純メタング型対応で、ポケモン6種
  // （メガルカリオZex／メタング／ダンバル／メタグロス／ゲノセクトex／シェイミ）と
  // トレーナーズ5種（タケシのスカウト／ロケット団のラムダ／からておうの稽古／
  // コルニの本気／ファイトアリーナ）と基本鋼エネルギーを加えた。
  // 同日のイワパレス対応で、ポケモン4種（イシズマイ／イワパレス／ルリリ／
  // オーガポン いしずえのめんex）とトレーナーズ8種（ジャンボアイス／
  // おいしいおむすび／ポケギア3.0／ビワ／クセロシキのたくらみ／ミアレシティ／
  // お祭り会場／プリズムタワー）と特殊エネルギー3種（スパイク／ミスト／
  // グロウ草）を加えた。
  // 同日のフーディン対応で、ポケモン5種とトレーナーズ6種と特殊エネルギー2種を加えた。
  // 同日のヤドキング対応で、ポケモン6種（ヤドン／ヤドキング／キュレム／パーモット／
  // ミュウex／コノヨザル）とトレーナーズ3種（プライムキャッチャー／サーファー／
  // 夜のアカデミー）とブーメランエネルギーを加えた。進化連鎖を閉じるため
  // パモ／パモット／マンキー／オコリザルも追加した。
  // 同日のおまつりおんど対応で、ポケモン8種（トサキント／アズマオウ／
  // カジッチュ／カミッチュ／サルノリ／バチンキー／シガロコ／ベラカス）と
  // トレーナーズ3種（ツールスクラッパー／ブレイブバングル／グラジオの決戦）を加えた。
  // 同日のイルカマンex対応で、ポケモン3種（ヒトデマン／メガスターミーex／コダック）と
  // トレーナーズ2種（マキシマムベルト／マキシの熱血）を加えた。
  // 同日のタケルライコex対応で、ポケモン1種（ガチグマ アカツキex）を加えた。
  // 同日のバシャーモドラパルト対応で、ポケモン1種（ミネズミ）を加えた。
  // 同日のNのゾロアークex対応で、ポケモン8種とトレーナーズ4種を加えた。
  // 同日のメガレックウザex対応で、ポケモン4種（ヒビキのホウオウex／メガレックウザex／
  // レシラムex／テツノイバラex）とトレーナーズ2種（ぼうけんのランタン／マツバの確信）を加えた。
  // 同日のフーディン／ヨノワール対応で、ポケモン3種（ヨマワル／ヨノワールと進化連鎖用の
  // サマヨール）とネオアッパーエネルギーを加えた。
  // 2026-12-14 の旧メガルカリオex（闘）対応で、ポケモン3種（マクノシタ／
  // ハリテヤマ／メガジガルデex）とトレーナーズ1種（セイジ）と
  // ロック闘エネルギーを加えた。
  // 同日のシロナのガブリアスex対応で、ポケモン6種（シロナのフカマル／
  // ガバイト／ガブリアスex／ロゼリア／ロズレイド／ミカルゲ）と
  // トレーナーズ2種（シロナのパワーウエイト／活力の森）を加えた。
  // 同日のメタグロス／ゲノセクトex対応で、ポケモン2種（メガクチートex／
  // メガエアームドex）とトレーナーズ1種（ジプソ）を加えた。
  // 同日のメガドリュウズex／メタング対応で、ポケモン2種（モグリュー／
  // メガドリュウズex）とトレーナーズ4種（プレシャスキャリー／
  // ロケット団のレシーバー／エネルギーリサイクル／スグリ）を加えた。
  // 同日のメガフシギバナex／メガメガニウムex対応で、ポケモン8種（フシギダネ／
  // フシギソウ／メガフシギバナex／チコリータ／ベイリーフ／メガニウム／
  // メガメガニウムex／セレビィ）とトレーナーズ2種（むしとりセット／
  // スイレンのお世話）を加えた。
  assert.equal(seed.definitions.length, 322); // 2026-12-18 リオル（SVM-064）を加え321→322。2026-12-16 ピッピフーディン（しんじゅ型）対応で2種を加え319→321、 2026-12-16 ダイゴのメタグロスex対応で6種を加え313→319、 2026-12-16 カミッチュ／バチンキー対応で1種を加え312→313、同日 ブルンゲルex対応で8種を加え304→312、同日 マリィのオーロンゲex対応で5種を加え299→304、同日 メガヤンマex対応で6種を加え293→299、2026-12-15 ロケット団のミュウツーex対応で4種を加え289→293、同日 メガシャンデラex対応で7種を加え282→289、同日 メガサメハダーex対応で3種を加え279→282、同日 ヒビキのバクフーン対応で6種を加え273→279、同日 カミツオロチex対応でカミツオロチex1種を加え272→273、同日 メガスターミーex単独デッキ対応で夜の鉱山1種を加え271→272、2026-12-14 ソウブレイズex対応で3種を加え268→271、同日 オーガポン／オリーヴァ対応で4種を加え264→268、同日 メガリザードンXex／Yex対応で7種を加え257→264、同日 ばけがくれ対応で9種を加え248→257、同日 ロケット団のドンカラス対応で13種を加え217→230、同日のブリジュラスex対応で4種を加え230→234、同日のストリンダーバレット対応で6種を加え234→240、同日のメガサーナイトex対応で4種を加え240→244、同日のメガミミロップex対応で4種を加え244→248
  assert.equal(seed.definitions.filter((d) => d.category === "pokemon").length, 193); // 2026-12-18 リオル（SVM-064）を加え192→193。ピッピフーディン（しんじゅ型）対応でポケモン1種（ゲノセクト）追加、 ダイゴのメタグロスex対応でポケモン6種追加、 ブルンゲルex対応でポケモン7種追加、マリィのオーロンゲex対応でポケモン4種追加、メガヤンマex対応でポケモン4種追加、ロケット団のミュウツーex対応でポケモン4種追加、メガシャンデラex対応でポケモン6種追加、メガサメハダーex対応でポケモン3種追加、ヒビキのバクフーン対応でポケモン4種追加、カミツオロチex対応でポケモン1種追加（ソウブレイズex対応でポケモン2種追加）
  assert.equal(seed.definitions.filter((d) => d.category === "trainer").length, 108); // ピッピフーディン（しんじゅ型）対応でハンディサーキュレーター追加、 カミッチュ／バチンキー対応でハンドトリマー追加、ブルンゲルex対応でミステリーガーデン追加、マリィのオーロンゲex対応でスパイクタウンジム追加、メガヤンマex対応でスクランブルスイッチ追加、ヒビキのバクフーン対応でトレーナーズ2種追加、メガスターミーex単独デッキ対応で夜の鉱山追加（ソウブレイズex対応でゼイユ追加）
  assert.equal(seed.definitions.filter((d) => d.category === "energy").length, 21); // メガヤンマex対応でプリズムエネルギー追加、メガシャンデラex対応でレガシーエネルギー追加
});

test("D1: ダメージ変動式が formula で記録され、customHandler は無い", () => {
  const formulas = seed.actions.filter((a) => a.damage?.formula);
  // 当初の4件に、AST化ラウンド（2026-12-08）で式化した2件
  // （フルムーンロンド、とうしのつばさ）を加えた6件。
  // 課題9（2026-12-10）でヤヤコマ「ふいをつく」（coinFlipTimes flips 1）を加え7件。
  // コライドンex MC版是正（2026-12-12）で「ひひいろのキバ」（addIfCondition）を加え8件。
  // 2026-12-12 にワカシャモ「にどげり」（coinFlipTimes）とイーユイ「グラウンドメルト」（addIfCondition）を加え10件。
  // 同日のメガルカリオex対応でメレシー「カウンタージュエル」（addIfCondition）を加え11件。
  // 2026-12-13 にメガルカリオZex「ダンシングフィスト」（addIfCondition）を加え12件。
  assert.equal(formulas.length, 49); // 2026-12-18 リオル（SVM-064）を加え48→49。2026-12-17 監査の修正でロケット団のミュウツーex「イレイザーボール」を加え47→48。2026-12-16 エンジン拡張 第2弾 2b でむねんのイカリとパニッシュニードルを加え45→47。2026-12-16 エンジン拡張 第2弾 2a で数を数えるワザ21件を加え24→45。2026-12-16 エンジン拡張 第1弾で条件つきの追加ダメージ7件（ハングリージョー、ジュエルブレイク、きあいタックル、ダークフロスト、マキシマムドリル、パワープレス、ビッグバイト）を加え24件。 2026-12-15 メガシャンデラex対応でキュワワー「じゃれつく」（coinFlipTimes）を加え17件。 2026-12-13 ヤドキング対応で13件、同日のおまつりおんど対応でカミッチュ「ともだちのわ」とベラカス「サイコキネシス」（addPerCount）を加え15件。2026-12-14 メガミミロップex対応でサボネア「はねとばす」（coinFlipTimes）を加え16件。
  assert.equal(seed.actions.some((a) => a.customHandler), false);
  assert.deepEqual(actionByName("カプ・コケコex", "サンダーコネクト").damage, {
    base: 60,
    formula: { op: "addPerCount", per: 20, count: { kind: "pokemonInZone", side: "self", zone: "bench" } },
  });
  assert.equal(actionByName("オーガポン みどりのめんex", "まんようしぐれ").damage.formula.count.kind, "attachedEnergyOnActive");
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
  const exceptions = { "メガガルーラex": 3, "オーガポン みどりのめんex": 1, "ラティアスex": 2, "ナミイルカ": 1, "イルカマンex": 2, "イルカマン（変化）": 1, "イルカマン": 2, "ニャースex": 1, "タケルライコex": 3, "キチキギスex": 1, "パオジアン": 1, "テツノイサハex": 1, "ノココッチ": 3, "ドロンチ": 1, "ドラメシヤ": 1, "ドラパルトex": 1, "マシマシラ": 1, "ファイヤー": 1, "モモワロウ": 1, "コライドンex": 2 };
  // 課題9（2026-12-10）で追加した2種は、最初から公式値で登録したため
  // fieldStatus は confirmed-tcgdex（D2例外の扱いとは区別する）。
  // 2026-12-12 追加分も最初から公式値（バシャーモexは販売店2件の一致）で登録した。
  const officialNew = { "ヤヤコマ": 1, "ヒノヤコマ": 0, "アチャモ": 1, "ワカシャモ": 2, "イーユイ": 1, "バシャーモex": 2, "リオル": 2, "メガルカリオex": 2, "ソルロック": 1, "ルナトーン": 1, "メレシー": 1 };
  // 2026-12-13: D2 で「未記録＝0」だった6種を照合した（G-L09 の前提。docs/p3-01-review-2026-12-13.md）。
  // いどのめんとピッピexは公式で1（0から是正）。カプ・コケコexは SVM 046/175 版（にげる0）で、SV3a 版とは別のカード。
  const verified1213 = {
    "オーガポン いどのめんex": [1, "confirmed-official"], "リーリエのピッピex": [1, "confirmed-official"],
    "カプ・コケコex": [0, "confirmed-official"], "スボミー": [0, "confirmed-official"],
    "ファイアローex": [0, "confirmed-tcgdex"], "ノコッチ": [0, "confirmed-tcgdex"],
  };
  // 2026-12-13 のメガルカリオZex対応で追加した6種（公式値で登録）。
  const lucarioZ = { "メガルカリオZex": 2, "メタング": 2, "ダンバル": 1, "メタグロス": 3, "ゲノセクトex": 2, "シェイミ": 1 };
  // 2026-12-13 のイワパレス対応で追加した4種（イワパレスのみMC版の公式ID未確認のためTCGdex値）。
  const crustle = {
    "イシズマイ": [2, "confirmed-official"], "イワパレス": [3, "confirmed-tcgdex"],
    "ルリリ": [0, "confirmed-official"], "オーガポン いしずえのめんex": [1, "confirmed-official"],
  };
  // 2026-12-13 のフーディン対応で追加した5種（メガアブソルZexのみ二次情報補完）。
  const alakazam = {
    "ケーシィ": [1, "confirmed-tcgdex"], "ユンゲラー": [1, "confirmed-tcgdex"],
    "フーディン": [1, "confirmed-tcgdex"], "ムチュール": [0, "confirmed-tcgdex"],
    "メガアブソルZex": [1, "confirmed-secondary"],
  };
  // 2026-12-13 のヤドキング対応で追加した6種（にげるはTCGdex値）。
  const slowking = {
    "ヤドン": [2, "confirmed-tcgdex"], "ヤドキング": [3, "confirmed-tcgdex"],
    "キュレム": [2, "confirmed-tcgdex"], "パーモット": [1, "confirmed-tcgdex"],
    "ミュウex": [0, "confirmed-tcgdex"], "コノヨザル": [2, "confirmed-tcgdex"],
    "パモ": [1, "confirmed-tcgdex"], "パモット": [1, "confirmed-tcgdex"],
    "マンキー": [1, "confirmed-tcgdex"], "オコリザル": [2, "confirmed-tcgdex"],
  };
  // 2026-12-13 のおまつりおんど対応で追加した8種（にげるはTCGdex値）。
  const festival = {
    "トサキント": [1, "confirmed-tcgdex"], "アズマオウ": [1, "confirmed-tcgdex"],
    "カジッチュ": [1, "confirmed-tcgdex"], "カミッチュ": [2, "confirmed-tcgdex"],
    "サルノリ": [1, "confirmed-tcgdex"], "バチンキー": [2, "confirmed-tcgdex"],
    "シガロコ": [1, "confirmed-tcgdex"], "ベラカス": [1, "confirmed-tcgdex"],
  };
  // 2026-12-13 のイルカマンex対応で追加した3種（にげるはTCGdex値）。
  const palafin = {
    "ヒトデマン": [1, "confirmed-tcgdex"], "メガスターミーex": [2, "confirmed-tcgdex"],
    "コダック": [1, "confirmed-tcgdex"],
  };
  // 2026-12-13 のタケルライコex対応で追加した1種（にげるはTCGdex値）。
  const ragingBolt = { "ガチグマ アカツキex": [3, "confirmed-tcgdex"] };
  // 2026-12-13 のバシャーモドラパルト対応で追加した1種（にげるは二次情報補完）。
  const blazikenDragapult = { "ミネズミ": [1, "confirmed-secondary"] };
  // 2026-12-13 のNのゾロアークex対応で追加した8種。
  // 2026-12-13 のメガレックウザex対応で追加した4種（にげるはTCGdex値）。
  // 2026-12-13 のフーディン／ヨノワール対応で追加した3種（にげるはTCGdex値）。
  // 2026-12-14 の旧メガルカリオex（闘）対応で追加した3種（にげるはTCGdex値）。
  const megaLucario = {
    "マクノシタ": [2, "confirmed-tcgdex"], "ハリテヤマ": [3, "confirmed-tcgdex"],
    "メガジガルデex": [2, "confirmed-tcgdex"],
  };
  // 2026-12-14 のメタグロス／ゲノセクトex対応で追加した2種（にげるはTCGdex値。メガエアームドexは0）。
  const metagross = {
    "メガクチートex": [2, "confirmed-tcgdex"], "メガエアームドex": [0, "confirmed-tcgdex"],
  };
  // 2026-12-14 のメガドリュウズex／メタング対応で追加した2種（にげるはTCGdex値）。
  const megaExcadrill = {
    "モグリュー": [2, "confirmed-tcgdex"], "メガドリュウズex": [4, "confirmed-tcgdex"],
  };
  // 2026-12-14 のメガフシギバナex／メガメガニウムex対応で追加した8種（にげるはTCGdex値）。
  const megaVenusaur = {
    "フシギダネ": [2, "confirmed-tcgdex"], "フシギソウ": [3, "confirmed-tcgdex"],
    "メガフシギバナex": [4, "confirmed-tcgdex"], "チコリータ": [1, "confirmed-tcgdex"],
    "ベイリーフ": [2, "confirmed-tcgdex"], "メガニウム": [2, "confirmed-tcgdex"],
    "メガメガニウムex": [2, "confirmed-tcgdex"], "セレビィ": [1, "confirmed-tcgdex"],
  };
  // 2026-12-14 のシロナのガブリアスex対応で追加した6種（にげるはTCGdex値。ガブリアスexは0）。
  const cynthiaGarchomp = {
    "シロナのフカマル": [1, "confirmed-tcgdex"], "シロナのガバイト": [1, "confirmed-tcgdex"],
    "シロナのガブリアスex": [0, "confirmed-tcgdex"], "シロナのロゼリア": [1, "confirmed-tcgdex"],
    "シロナのロズレイド": [1, "confirmed-tcgdex"], "シロナのミカルゲ": [1, "confirmed-tcgdex"],
  };
  const alakazamDusknoir = {
    "ヨマワル": [1, "confirmed-tcgdex"], "サマヨール": [2, "confirmed-tcgdex"],
    "ヨノワール": [3, "confirmed-tcgdex"],
  };
  const megaRayquaza = {
    "ヒビキのホウオウex": [2, "confirmed-tcgdex"], "メガレックウザex": [2, "confirmed-tcgdex"],
    "レシラムex": [2, "confirmed-tcgdex"], "テツノイバラex": [4, "confirmed-tcgdex"],
  };
  const nZoroark = {
    "Nのゾロア": [1, "confirmed-tcgdex"], "Nのゾロアークex": [2, "confirmed-official"],
    "Nのゼクロム": [2, "confirmed-official"], "モモワロウex": [1, "confirmed-official"],
    "Nのレシラム": [2, "confirmed-official"], "イベルタル": [0, "confirmed-official"],
    "Nのダルマッカ": [2, "confirmed-secondary-2sources"],
    "Nのヒヒダルマ": [3, "confirmed-tcgdex"],
  };
  // 2026-12-14 のゲッコウガex／メガユキメノコex対応で追加した5種（にげるはTCGdex値）。
  const greninja = {
    "ケロマツ": [1, "confirmed-tcgdex"], "ゲコガシラ": [1, "confirmed-tcgdex"],
    "ゲッコウガex": [1, "confirmed-tcgdex"], "ユキワラシ": [1, "confirmed-tcgdex"],
    "メガユキメノコex": [1, "confirmed-tcgdex"],
  };
  // 2026-12-14 のロケット団のドンカラス対応で追加した5種（にげるはTCGdex値）。
  const rocketHonchkrow = {
    "ロケット団のヤミカラス": [1, "confirmed-tcgdex"], "ロケット団のドンカラス": [1, "confirmed-tcgdex"],
    "ロケット団のポリゴン": [1, "confirmed-tcgdex"], "ロケット団のポリゴン2": [1, "confirmed-tcgdex"],
    "ロケット団のフリーザー": [1, "confirmed-tcgdex"],
  };
  // 2026-12-14 のブリジュラスex対応で追加した3種（にげるはTCGdex値）。
  const archaludon = {
    "ジュラルドン": [2, "confirmed-tcgdex"], "ブリジュラスex": [2, "confirmed-tcgdex"],
    "スピンロトム": [1, "confirmed-tcgdex"],
  };
  // 2026-12-14 のストリンダーバレット対応で追加した5種（にげるはTCGdex値）。
  const toxtricity = {
    "エレズン": [1, "confirmed-tcgdex"], "ストリンダー": [2, "confirmed-tcgdex"],
    "ロケット団のニューラ": [1, "confirmed-tcgdex"], "アラブルタケ": [3, "confirmed-tcgdex"],
    "メガアブソルex": [2, "confirmed-tcgdex"],
  };
  // 2026-12-14 のメガサーナイトex対応で追加した3種（にげるはTCGdex値）。
  const gardevoir = {
    "ラルトス": [1, "confirmed-tcgdex"], "キルリア": [1, "confirmed-tcgdex"],
    "メガサーナイトex": [2, "confirmed-tcgdex"],
  };
  // 2026-12-14 のメガミミロップex対応で追加した4種（にげるはTCGdex値）。
  // 2026-12-14 のばけがくれ対応で追加した6種（にげるはTCGdex値、チャデスは0を明示）。
  const banette = {
    "チャデス": [0, "confirmed-tcgdex"], "ヤバソチャ": [1, "confirmed-tcgdex"],
    "カゲボウズ": [1, "confirmed-tcgdex"], "ジュペッタ": [1, "confirmed-tcgdex"],
    "ミカルゲ": [1, "confirmed-tcgdex"], "ダダリン": [3, "confirmed-tcgdex"],
  };
  // 2026-12-14 のメガリザードンXex／Yex対応で追加した5種（にげるはTCGdex値）。
  const charizard = {
    "ヒトカゲ": [2, "confirmed-tcgdex"], "リザード": [2, "confirmed-tcgdex"],
    "メガリザードンXex": [2, "confirmed-tcgdex"], "メガリザードンYex": [1, "confirmed-tcgdex"],
    "オドリドリex": [1, "confirmed-tcgdex"],
  };
  // 2026-12-14 のオーガポン／オリーヴァ対応で追加した3種
  // （ミニーブ／オリーニョは二次情報2件以上の一致、オリーヴァexも二次情報）。
  const ogerponArboliva = {
    "ミニーブ": [1, "confirmed-secondary-2sources"],
    "オリーニョ": [1, "confirmed-secondary-2sources"],
    "オリーヴァex": [2, "confirmed-secondary-2sources"],
  };
  // 2026-12-14 のソウブレイズex対応で追加した2種（にげるは二次情報2件以上の一致）。
  const ceruledge = {
    "カルボウ": [1, "confirmed-secondary-2sources"],
    "ソウブレイズex": [2, "confirmed-secondary-2sources"],
  };
  // 2026-12-15 のカミツオロチex対応で追加した1種（にげるは二次情報2件以上の一致）。
  const hydrapple = {
    "カミツオロチex": [3, "confirmed-secondary-2sources"],
  };
  // 2026-12-15 のヒビキのバクフーン対応で追加した4種（にげるは二次情報2件以上の一致）。
  const ethanTyphlosion = {
    "ヒビキのヒノアラシ": [1, "confirmed-secondary-2sources"],
    "ヒビキのマグマラシ": [1, "confirmed-secondary-2sources"],
    "ヒビキのバクフーン": [2, "confirmed-secondary-2sources"],
    "ビクティニ": [1, "confirmed-secondary-2sources"],
  };
  // 2026-12-15 のメガサメハダーex対応で追加した3種（にげるは二次情報2件以上の一致、メガサメハダーexは0を明示）。
  const megaSharpedo = {
    "キバニア": [1, "confirmed-secondary-2sources"],
    "メガサメハダーex": [0, "confirmed-secondary-2sources"],
    "シャリタツ": [1, "confirmed-secondary-2sources"],
  };
  // 2026-12-15 のメガシャンデラex対応で追加した6種（にげるは二次情報2件以上の一致）。
  const megaChandelure = {
    "ヒトモシ": [1, "confirmed-secondary-2sources"],
    "ランプラー": [1, "confirmed-secondary-2sources"],
    "メガシャンデラex": [2, "confirmed-secondary-2sources"],
    "シャンデラ": [2, "confirmed-secondary-2sources"],
    "キュワワー": [1, "confirmed-secondary-2sources"],
    "リグレー": [1, "confirmed-secondary-2sources"],
  };
  // 2026-12-15 のロケット団のミュウツーex対応で追加した4種（にげるはTCGdex値、ミミッキュは0を明示）。
  // 2026-12-16 のメガヤンマex対応で追加した4種（ヤンヤンマ／パルデア ケンタロスは二次情報複数件、他はTCGdex値。ヤンヤンマは0を明示）。
  // 2026-12-16 のマリィのオーロンゲex対応で追加した4種（にげるは二次情報複数件の一致）。
  // 2026-12-16 のブルンゲルex対応で追加した7種（にげるは二次情報複数件の一致）。
  // 2026-12-16 のダイゴのメタグロスex対応で追加した6種（にげるは二次情報複数件の一致）。
  // 2026-12-16 のピッピフーディン（しんじゅ型）対応で追加した1種（にげるは二次情報複数件の一致）。
  const alakazamShinju = {
    "ゲノセクト": [1, "confirmed-secondary-2sources"],
  };
  const stevenMetagross = {
    "ポッチャマ": [1, "confirmed-secondary-2sources"], "ポッタイシ": [2, "confirmed-secondary-2sources"],
    "エンペルトex": [2, "confirmed-secondary-2sources"], "ダイゴのダンバル": [1, "confirmed-secondary-2sources"],
    "ダイゴのメタング": [2, "confirmed-secondary-2sources"], "ダイゴのメタグロスex": [3, "confirmed-secondary-2sources"],
  };
  const jellicent = {
    "ゴビット": [3, "confirmed-secondary-2sources"], "メガゴルーグex": [3, "confirmed-secondary-2sources"],
    "プルリル": [3, "confirmed-secondary-2sources"], "ブルンゲルex": [3, "confirmed-secondary-2sources"],
    "サケブシッポex": [1, "confirmed-secondary-2sources"], "アンノーン": [1, "confirmed-secondary-2sources"],
    "ハバタクカミ": [1, "confirmed-secondary-2sources"],
  };
  const marnieGrimmsnarl = {
    "マリィのベロバー": [1, "confirmed-secondary-2sources"], "マリィのギモー": [1, "confirmed-secondary-2sources"],
    "マリィのオーロンゲex": [2, "confirmed-secondary-2sources"], "ユキメノコ": [1, "confirmed-secondary-2sources"],
  };
  const megaYanmega = {
    "ヤンヤンマ": [0, "confirmed-secondary-2sources"], "メガヤンマex": [1, "confirmed-tcgdex"],
    "レジギガス": [4, "confirmed-tcgdex"], "パルデア ケンタロス": [2, "confirmed-secondary-2sources"],
  };
  const rocketMewtwo = {
    "ロケット団のタマンチュラ": [1, "confirmed-tcgdex"], "ロケット団のワナイダー": [2, "confirmed-tcgdex"],
    "ロケット団のミミッキュ": [0, "confirmed-tcgdex"], "ロケット団のミュウツーex": [3, "confirmed-tcgdex"],
  };
  const lopunny = {
    "ミミロル": [1, "confirmed-tcgdex"], "メガミミロップex": [1, "confirmed-tcgdex"],
    "サボネア": [2, "confirmed-tcgdex"], "ノクタス": [2, "confirmed-tcgdex"],
  };
  for (const d of seed.definitions.filter((x) => x.category === "pokemon")) {
    assert.notEqual(d.fieldStatus.retreatCost, "user-decision-d2", `${d.name} のにげるコストが未照合のまま`);
    if (d.name in alakazamShinju) {
      assert.equal(d.retreatCost, alakazamShinju[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, alakazamShinju[d.name][1], d.name);
    } else if (d.name in stevenMetagross) {
      assert.equal(d.retreatCost, stevenMetagross[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, stevenMetagross[d.name][1], d.name);
    } else if (d.name in jellicent) {
      assert.equal(d.retreatCost, jellicent[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, jellicent[d.name][1], d.name);
    } else if (d.name in marnieGrimmsnarl) {
      assert.equal(d.retreatCost, marnieGrimmsnarl[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, marnieGrimmsnarl[d.name][1], d.name);
    } else if (d.name in megaYanmega) {
      assert.equal(d.retreatCost, megaYanmega[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaYanmega[d.name][1], d.name);
    } else if (d.name in rocketMewtwo) {
      assert.equal(d.retreatCost, rocketMewtwo[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, rocketMewtwo[d.name][1], d.name);
    } else if (d.name in megaChandelure) {
      assert.equal(d.retreatCost, megaChandelure[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaChandelure[d.name][1], d.name);
    } else if (d.name in megaSharpedo) {
      assert.equal(d.retreatCost, megaSharpedo[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaSharpedo[d.name][1], d.name);
    } else if (d.name in ethanTyphlosion) {
      assert.equal(d.retreatCost, ethanTyphlosion[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, ethanTyphlosion[d.name][1], d.name);
    } else if (d.name in hydrapple) {
      assert.equal(d.retreatCost, hydrapple[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, hydrapple[d.name][1], d.name);
    } else if (d.name in ceruledge) {
      assert.equal(d.retreatCost, ceruledge[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, ceruledge[d.name][1], d.name);
    } else if (d.name in ogerponArboliva) {
      assert.equal(d.retreatCost, ogerponArboliva[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, ogerponArboliva[d.name][1], d.name);
    } else if (d.name in charizard) {
      assert.equal(d.retreatCost, charizard[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, charizard[d.name][1], d.name);
    } else if (d.name in banette) {
      assert.equal(d.retreatCost, banette[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, banette[d.name][1], d.name);
    } else if (d.name in lopunny) {
      assert.equal(d.retreatCost, lopunny[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, lopunny[d.name][1], d.name);
    } else if (d.name in gardevoir) {
      assert.equal(d.retreatCost, gardevoir[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, gardevoir[d.name][1], d.name);
    } else if (d.name in toxtricity) {
      assert.equal(d.retreatCost, toxtricity[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, toxtricity[d.name][1], d.name);
    } else if (d.name in archaludon) {
      assert.equal(d.retreatCost, archaludon[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, archaludon[d.name][1], d.name);
    } else if (d.name in rocketHonchkrow) {
      assert.equal(d.retreatCost, rocketHonchkrow[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, rocketHonchkrow[d.name][1], d.name);
    } else if (d.name in greninja) {
      assert.equal(d.retreatCost, greninja[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, greninja[d.name][1], d.name);
    } else if (d.name in megaVenusaur) {
      assert.equal(d.retreatCost, megaVenusaur[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaVenusaur[d.name][1], d.name);
    } else if (d.name in megaExcadrill) {
      assert.equal(d.retreatCost, megaExcadrill[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaExcadrill[d.name][1], d.name);
    } else if (d.name in metagross) {
      assert.equal(d.retreatCost, metagross[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, metagross[d.name][1], d.name);
    } else if (d.name in cynthiaGarchomp) {
      assert.equal(d.retreatCost, cynthiaGarchomp[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, cynthiaGarchomp[d.name][1], d.name);
    } else if (d.name in megaLucario) {
      assert.equal(d.retreatCost, megaLucario[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaLucario[d.name][1], d.name);
    } else if (d.name in alakazamDusknoir) {
      assert.equal(d.retreatCost, alakazamDusknoir[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, alakazamDusknoir[d.name][1], d.name);
    } else if (d.name in megaRayquaza) {
      assert.equal(d.retreatCost, megaRayquaza[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, megaRayquaza[d.name][1], d.name);
    } else if (d.name in nZoroark) {
      assert.equal(d.retreatCost, nZoroark[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, nZoroark[d.name][1], d.name);
    } else if (d.name in blazikenDragapult) {
      assert.equal(d.retreatCost, blazikenDragapult[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, blazikenDragapult[d.name][1], d.name);
    } else if (d.name in ragingBolt) {
      assert.equal(d.retreatCost, ragingBolt[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, ragingBolt[d.name][1], d.name);
    } else if (d.name in palafin) {
      assert.equal(d.retreatCost, palafin[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, palafin[d.name][1], d.name);
    } else if (d.name in festival) {
      assert.equal(d.retreatCost, festival[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, festival[d.name][1], d.name);
    } else if (d.name in slowking) {
      assert.equal(d.retreatCost, slowking[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, slowking[d.name][1], d.name);
    } else if (d.name in alakazam) {
      assert.equal(d.retreatCost, alakazam[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, alakazam[d.name][1], d.name);
    } else if (d.name in crustle) {
      assert.equal(d.retreatCost, crustle[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, crustle[d.name][1], d.name);
    } else if (d.name in lucarioZ) {
      assert.equal(d.retreatCost, lucarioZ[d.name], d.name);
      assert.equal(d.fieldStatus.retreatCost, "confirmed-official", d.name);
    } else if (d.name in verified1213) {
      assert.equal(d.retreatCost, verified1213[d.name][0], d.name);
      assert.equal(d.fieldStatus.retreatCost, verified1213[d.name][1], d.name);
    } else if (d.variant === "SVM-064") { // 2026-12-18 同じ名前の別の版（M1L-028 は officialNew の 2）
      assert.equal(d.retreatCost, 1, d.name);
      assert.equal(d.fieldStatus.retreatCost, "confirmed-official", d.name);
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
  // 2026-12-13 のメガルカリオZex対応の6種（うち5種は草-30、シェイミは抵抗力なし）を加え43種。
  // 同日のイワパレス対応の4種（いずれも抵抗力なし）を加え47種。
  // 同日のフーディン対応の5種（いずれも闘-30で確定）を加え52種。
  // 同日のヤドキング対応の6種（ヤドン／ヤドキング／ミュウexは闘-30、
  // キュレム／パーモット／コノヨザルは抵抗力なし）を加え58種。
  // 進化元の4種（いずれも抵抗力なし）を加え62種。
  // 同日のおまつりおんど対応の8種（いずれも抵抗力なし）を加え70種。
  // 同日のイルカマンex対応の3種（いずれも抵抗力なし）を加え73種。
  // 同日のタケルライコex対応の1種（抵抗力なし）を加え74種。
  // 同日のバシャーモドラパルト対応の1種（抵抗力なし）を加え75種。
  // 同日のNのゾロアークex対応の8種（イベルタルは闘-30、他7種は抵抗力なし）を加え83種。
  // 同日のメガレックウザex対応の4種（メガレックウザexは闘-30、他3種は抵抗力なし）を加え87種。
  // 同日のフーディン／ヨノワール対応の3種（いずれも闘-30）を加え90種。
  assert.equal(poke.filter((d) => d.fieldStatus.resistance !== "unconfirmed").length, 193); // 2026-12-18 リオル（SVM-064）を加え192→193。2026-12-16 ピッピフーディン（しんじゅ型）対応の1種（草-30）を加え191→192、 2026-12-16 ダイゴのメタグロスex対応の6種（草-30が4種、抵抗力なし2種）を加え185→191、 2026-12-16 ブルンゲルex対応の7種（闘-30が6種、抵抗力なし1種）を加え178→185、同日 マリィのオーロンゲex対応の4種（いずれも抵抗力なし）を加え174→178、同日 メガヤンマex対応の4種（闘-30が2種、抵抗力なし2種）を加え170→174、2026-12-15 ロケット団のミュウツーex対応の4種（抵抗力なし2種、闘-30が2種）を加え166→170、同日 メガシャンデラex対応の6種（闘-30が4種、抵抗力なし2種）を加え160→166、同日 メガサメハダーex対応の3種（いずれも抵抗力なし）を加え157→160、同日 ヒビキのバクフーン対応の4種（いずれも抵抗力なし）を加え153→157、同日 カミツオロチex対応の1種（抵抗力なし）を加え152→153、2026-12-14 ソウブレイズex対応の2種（いずれも抵抗力なし）を加え150→152、同日 オーガポン／オリーヴァ対応の3種（いずれも抵抗力なし）を加え147→150、同日 メガリザードンXex／Yex対応の5種（いずれも抵抗力なし）を加え142→147、同日 ばけがくれ対応の6種（抵抗力なし2種、闘-30が4種）を加え136→142、同日 メガミミロップex対応の4種（いずれも抵抗力なし）を加え132→136、同日のメガサーナイトex対応の3種（いずれも闘-30）を加え129→132、同日のストリンダーバレット対応の5種（いずれも抵抗力なし）を加え124→129、同日のブリジュラスex対応の3種（草-30が2種、闘-30が1種）を加え121→124、同日のロケット団のドンカラス対応の5種（闘-30が3種、抵抗力なしが2種）を加え116→121、同日のゲッコウガex対応の5種（いずれも抵抗力なし）を加え111→116、同日のメガフシギバナex対応の8種（いずれも抵抗力なし）を加え103→111、同日のメガドリュウズex対応の2種（抵抗力なし／草-30）を加え101→103、 旧メガルカリオex対応の3種を加え90→93、同日のシロナのガブリアスex対応の6種（いずれも抵抗力なし）を加え93→99、同日のメタグロス／ゲノセクトex対応の2種（草-30／闘-30）を加え99→101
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
  // 2026-12-13 のメガルカリオZex対応の12種（出典つき）を加え 81。
  // 同日のイワパレス対応の15種（出典つき）を加え 96。
  // 同日のフーディン対応の13種（出典つき）を加え 109。
  // 同日のヤドキング対応の14種（出典つき、進化元4種含む）を加え 123。
  // 同日のおまつりおんど対応の11種（出典つき）を加え 134。
  // 同日のイルカマンex対応の5種（出典つき）を加え 139。
  // 同日のタケルライコex対応の1種（出典つき）を加え 140。
  // 同日のバシャーモドラパルト対応の1種（出典つき）を加え 141。
  // 同日のNのゾロアークex対応の12種（出典つき）を加え 153。
  // 同日のメガレックウザex対応の6種（出典つき）を加え 159。
  // 同日のフーディン／ヨノワール対応の4種（出典つき）を加え 163。
  // 2026-12-14 の旧メガルカリオex（闘）対応の5種（出典つき）を加え 168。
  // 同日のシロナのガブリアスex対応の8種（出典つき）を加え 176。
  // 同日のメタグロス／ゲノセクトex対応の3種（出典つき）を加え 179。
  // 同日のメガドリュウズex／メタング対応の6種（出典つき）を加え 185。
  // 同日のメガフシギバナex／メガメガニウムex対応の10種（出典つき）を加え 195。
  assert.equal(withSources.length, 305); // 2026-12-18 リオル（SVM-064）を加え304→305。2026-12-16 ピッピフーディン（しんじゅ型）対応の2種（出典つき）を加え302→304、 2026-12-16 ダイゴのメタグロスex対応の6種（出典つき）を加え296→302、 2026-12-16 カミッチュ／バチンキー対応の1種（出典つき）を加え295→296、同日 ブルンゲルex対応の8種（出典つき）を加え287→295、同日 マリィのオーロンゲex対応の5種（出典つき）を加え282→287、同日 メガヤンマex対応の5種（出典つき、ヤンヤンマは公式ID未確認で出典なし）を加え277→282、2026-12-15 ロケット団のミュウツーex対応の4種（出典つき）を加え273→277、同日 メガシャンデラex対応の6種（出典つき、ヒトモシは公式ID未確認で出典なし）を加え267→273、同日 メガサメハダーex対応の3種（出典つき、キバニアは公式ID特定のみで二次情報）を加え264→267、同日 ヒビキのバクフーン対応の6種（出典つき）を加え258→264、同日 カミツオロチex対応の1種（出典つき）を加え257→258、同日 メガスターミーex単独デッキ対応の1種（出典つき）を加え256→257、2026-12-14 ソウブレイズex対応の3種（出典つき、カルボウは公式ID特定のみで二次情報）を加え253→256、同日 オーガポン／オリーヴァ対応の4種（出典つき、ミニーブ／オリーニョは公式ID特定のみで二次情報）を加え249→253、同日 メガリザードンXex／Yex対応の7種（出典つき、ヒトカゲ／リザードはTCGdexのみ）を加え242→249、同日 ばけがくれ対応の9種（出典つき、パーフェクトミキサーはTCGdexのみ）を加え233→242、同日 ロケット団のドンカラス対応の13種（出典つき）を加え202→215、同日のブリジュラスex対応の4種（出典つき）を加え215→219、同日のストリンダーバレット対応の6種（出典つき）を加え219→225、同日のメガサーナイトex対応の4種（出典つき）を加え225→229、同日のメガミミロップex対応の4種（出典つき）を加え229→233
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

test("公式照合（2026-12-12）: テラスタルは オーガポンex 3種・ドラパルトex・コライドンex・ゲッコウガex・ソウブレイズex の7種", () => {
  // 2026-12-13 のイワパレス対応でオーガポン いしずえのめんexを、2026-12-14 のゲッコウガex対応でゲッコウガexを、同日のソウブレイズex対応でソウブレイズexを追加した。
  const tera = seed.definitions.filter((d) => d.isTerastal === true).map((d) => d.name).sort();
  assert.deepEqual(tera, ["オーガポン いしずえのめんex", "オーガポン いどのめんex", "オーガポン みどりのめんex", "コライドンex", "ドラパルトex", "ゲッコウガex", "ソウブレイズex"].sort());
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
  assert.deepEqual(byName["カプ・コケコex"], ["H"]); // 2026-12-17 二次情報2件で補完
});
