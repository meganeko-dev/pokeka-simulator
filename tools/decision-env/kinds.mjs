// 判断種別の一覧（WP-1B B1 で確定。仕様書 第1.6節・第6.3節）
// 判断種別は、判断APIの網羅率の分母にする。棚卸しの54行（仕様書 第1節）は漏れの確認に使い、分母には使わない。
// 各行の stage は、その種別の判断の口を付ける段階（docs/cpu-ml-wp1b-stage-plan-2026-12-19.md）。

export const DECISION_KINDS = [
  { kind: "firstPlayer", rows: ["S-01"], stage: "B4", multi: false, note: "先攻を外から決める自己対戦（--swap both）では判断にならない" },
  { kind: "extraDraw", rows: ["S-04"], stage: "B4", multi: false, note: "候補は0〜上限の枚数。人間がマリガンしたときの CPU 側も判断にする" },
  { kind: "setupActive", rows: ["S-06"], stage: "B4", multi: false },
  { kind: "setupBench", rows: ["S-07"], stage: "B4", multi: true, note: "1匹ずつ選び、STOP 可。0匹も選べる" },
  { kind: "action", rows: ["T-02", "T-03", "T-04", "T-05", "T-06", "T-07", "T-08", "T-09", "T-10", "T-11", "T-12", "T-13", "T-14", "T-16"], stage: "B2", multi: false,
    note: "番の行動。手貼り・進化・にげるは対象まで展開した1段の候補にする（仕様書 第2.3節）。暗黙の STOP は endTurn" },
  { kind: "retreatPayment", rows: ["T-15"], stage: "B4", multi: true, conditional: true, note: "支払いの組み合わせが2通り以上のときだけ判断にする" },
  { kind: "search", rows: ["E-01", "E-12", "L-03", "L-04"], stage: "B3", multi: true, note: "E-12（並べる順）は ordered の制約。L-03・L-04 は B5 でカタログへ移した（ハイパーボール・シアノの定義の効果の手順）" },
  { kind: "lookTop", rows: ["E-02", "E-12"], stage: "B3", multi: true },
  { kind: "chooseCards", rows: ["E-03", "E-12", "L-01"], stage: "B3", multi: true, note: "手札・トラッシュ・場のカード。スタジアムやどうぐのトラッシュも含む（発生源の効果ごとの内訳は網羅の表）。L-01（ふしぎなアメで進化させる手札の2進化ポケモン）は B5 で移した。B1 の対応表では search としたが、手札から選ぶのでこちら" },
  { kind: "energyUnits", rows: ["E-04"], stage: "B3", multi: true, note: "付いているエネルギーを単位で選ぶ。足りない選び方のあと続けて選ぶときは、別の判断として出す" },
  { kind: "choosePokemon", rows: ["E-05", "E-06", "E-07", "L-01"], stage: "B3", multi: true, note: "E-06（繰り返しの配分）は1回ずつ別の判断（repeatIndex）。E-07（効果で付ける相手）を含む" },
  { kind: "chooseNumber", rows: ["E-08"], stage: "B3", multi: false },
  { kind: "chooseOption", rows: ["E-09"], stage: "B3", multi: false },
  { kind: "optional", rows: ["E-10"], stage: "B3", multi: false, note: "任意効果を使うか。進化したときの特性を使うか（onEvolve）も含む" },
  { kind: "handCost", rows: ["E-11", "L-02"], stage: "B3", multi: true },
  { kind: "mightyChange", rows: ["E-13"], stage: "B3", multi: false, note: "仕様書 第2.2節の kind の列に無かったので足した" },
  { kind: "promote", rows: ["E-16", "K-03"], stage: "B3/B4", multi: false, note: "E-16（効果のきぜつ）の口は B3、K-03（ワザ・ポケモンチェックのきぜつ）は B4" },
  { kind: "prizePosition", rows: ["K-01", "K-02"], stage: "B4", multi: true, conditional: true, note: "位置の中身が正当な記憶で分かるときだけ判断にする（仕様書 第2.4節）。B1 では常に非公開として自動で進める" },
  { kind: "benchOverflow", rows: ["K-05"], stage: "B4", multi: true },
];

// 判断にしない行（記録だけ）
export const NON_DECISION_ROWS = {
  forced: ["S-03", "T-01", "E-15", "K-04", "K-06", "K-07"],
  chance: ["S-02", "S-09", "E-14"],
  ui: ["S-05", "S-08"],
  virtual: ["T-17"],
  reachCheck: ["L-05"], // 到達確認だけ。到達したら試験は失敗（仕様書 第1.4節）
};

// 棚卸しの54行（仕様書 第1節）
export const INVENTORY_ROWS = [
  ...["S-01", "S-02", "S-03", "S-04", "S-05", "S-06", "S-07", "S-08", "S-09"],
  ...Array.from({ length: 17 }, (_, i) => "T-" + String(i + 1).padStart(2, "0")),
  ...Array.from({ length: 16 }, (_, i) => "E-" + String(i + 1).padStart(2, "0")),
  ...["L-01", "L-02", "L-03", "L-04", "L-05"],
  ...Array.from({ length: 7 }, (_, i) => "K-" + String(i + 1).padStart(2, "0")),
];

// 旧トレーナー処理の名前（自己対戦の記録 legacyTrainer の名前）
export const LEGACY_ROWS = {
  "L-01": ["ふしぎなアメ"],
  "L-02/L-03": ["ハイパーボール"],
  "L-04": ["シアノ"],
  "L-05": ["なかよしポフィン", "アカマツ", "トウコ", "ポケパッド", "リーリエの決心", "大漁ネット", "ボスの指令"],
};
/** 旧トレーナー処理の記録（名前 → 回数）のうち、L-01〜L-05 の行に入ったもの。到達したら試験は失敗（仕様書 第1.4節） */
export function legacyReached(legacy) {
  return Object.entries(legacy || {}).filter(([n, c]) => c > 0 && legacyRowOf(n) !== "L-other").map(([n, c]) => legacyRowOf(n) + ":" + n + "x" + c);
}
export function legacyRowOf(name) {
  for (const [row, names] of Object.entries(LEGACY_ROWS)) if (names.includes(name)) return row;
  return "L-other";
}

/** 行ID → 判断種別（または記録だけの区分）。1つの行が複数の種別に入ることがある（E-12、L-01） */
export function rowCoverage() {
  const m = new Map(INVENTORY_ROWS.map((r) => [r, []]));
  for (const k of DECISION_KINDS) for (const r of k.rows) m.get(r)?.push(k.kind);
  for (const [cls, rows] of Object.entries(NON_DECISION_ROWS)) for (const r of rows) m.get(r)?.push("(" + cls + ")");
  return m;
}

// 影の記録の点（エンジンの decisionTap）→ 判断種別。evolveTarget は番の行動の候補の展開（B2）で action に入る
export const TAP_TO_KIND = { evolveTarget: "action" };
