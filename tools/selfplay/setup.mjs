// 対戦準備（設計メモ 第4節・第15.1節）。
// 本番の関数（newGame → doCoinFlip → chooseFirst → dealOpeningHands → マリガン →
// finishPlacement → cpuPlace / finalizeSetup）を本番と同じ順に呼ぶ。
// 画面の操作が必要な部分（you 側の配置、相手のマリガン時の追加ドロー枚数）だけを、
// 本番CPUと同じ規則でCLIが代わりに決める。
import { runIn } from "./engine-host.mjs";

// 実行環境の中に置く補助関数。
// __spPlaceLikeCpu は本番の自動配置 cpuPlaceSide（index.html。cpuPlace もこれを使う）を、指定した側に当てる。
// 配置の優先度とベンチの上限は、その側の方針（js/cpu-policy.js）から読む。
export const SETUP_HELPERS = `
window.__spPlaceLikeCpu=function(key){ return cpuPlaceSide(key); };
`;

/**
 * 実験のシード → エンジンに渡すシード。
 * エンジンの乱数は32ビットの線形合同法（index.html の rng）で、シードをそのまま状態にする。
 * 連番のシード（10000, 10001, …）をそのまま渡すと最初の乱数がほとんど変わらず（1つ違うと約0.0004）、
 * 最初にシャッフルされる you 側の山札の上のほう（初手になる）が試合をまたいで偏る。
 * ゲートBのあとの調査で、これが担当側による偏りの原因だった（docs/selfplay-cli-worklog-2026-12-13.md 第8節）。
 * そこで、実験のシードを混ぜてから（murmur3 の最後の混ぜ方）エンジンのシードにする。
 */
export const SEED_MAPPING = "mix32-v1";
export function engineSeedOf(seed) {
  let h = seed >>> 0;
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return 11 + ((h >>> 0) % 900000000); // 最後の ^= は符号付きになるので、符号なしに戻してから割る
}

/** newGame の式 (Date.now() % 900000000) + floor(Math.random()*99999) + 11 で、エンジンのシードが engineSeedOf(seed) になるよう差し替える。エンジンのシードを返す */
export function setNewGameSeed(ctrl, seed) {
  if (!(seed >= 11 && seed <= 900000010)) throw new Error(`シードは 11〜900,000,010 の範囲で指定する: ${seed}`);
  const engineSeed = engineSeedOf(seed);
  ctrl.now = () => engineSeed - 11;
  ctrl.random = () => 0;
  return engineSeed;
}

export function tiebreakSeed(seed, k) {
  return 11 + ((seed * 31 + k) % 899999990);
}

/**
 * 対戦準備を行う。newGame はすでに呼ばれていること（S.setup.step==='coin'）。
 * first: null（コインに勝った側が方針の chooseFirst で選ぶ）/ 'you' / 'cpu'（コインは必ず投げたうえで上書き）
 * 返り値: { coinWinner, firstPlayer, mulligans:{you,cpu}, extra:{you,cpu}, placement:{you,cpu} }
 */
export function runSetup(win, ctrl, first) {
  const S = () => win.S;
  if (S().setup.step !== "coin") throw new Error("setup: newGame 直後の状態ではない: " + S().setup.step);
  S().autoSides = { you: true, cpu: true };
  win.doCoinFlip(); // 乱数を1回使う
  const coinWinner = S().setup.coinWinner;
  // first の指定が無ければ、コインに勝った側が自分の方針（chooseFirst。既定は先攻）で選ぶ
  let firstPlayer = first || win.cpuChooseFirstFor(coinWinner);
  let firstChosenBy = first ? "forced" : "policy:" + coinWinner;
  // 判断環境の口（WP-1B B1 は影の記録、B4 から外の方策が選べる）。無ければ何もしない
  if (!first && win.__decisionTap) {
    const ext = win.__decisionTap({ kind: "firstPlayer", actor: coinWinner, chosen: firstPlayer });
    if (ext && ext.override) { firstPlayer = ext.value; firstChosenBy = "external:" + coinWinner; }
  }
  win.chooseFirst(firstPlayer); // → dealOpeningHands → checkMulliganStep
  let guard = 0;
  while (S().setup.step === "mulligan") {
    if (++guard > 200) throw new Error("setup: マリガンが終わらない");
    const st = S().setup;
    if (st.mullStage === "cpu-extra") {
      // 本番では人間が追加ドローの枚数を選ぶ。CLIは上限まで必ず引く（本番CPUの既定と同じ）
      const allow = win.cpuExtraAllowance();
      let extraN = allow;
      // 判断環境の口（WP-1B B1 は影の記録、B4 から外の方策が 0〜上限を選べる）
      if (win.__decisionTap) { const ext = win.__decisionTap({ kind: "extraDraw", actor: "you", max: allow, chosenN: allow }); if (ext && ext.override) extraN = ext.value; }
      win.chooseCpuExtra(extraN);
    } else if (st.mullStage === "cpu-reveal") {
      win.finishCpuMulligan();
    } else {
      throw new Error("setup: 想定外のマリガン段階: " + st.mullStage);
    }
  }
  if (S().setup.step !== "placeYou") throw new Error("setup: 配置の段階に進まなかった: " + S().setup.step);
  if (!win.__spPlaceLikeCpu("you")) throw new Error("setup: you 側にたねポケモンがない");
  S().setup.youPlaced = true;
  win.finishPlacement(); // 中で cpuPlace() と finalizeSetup() を呼ぶ
  if (!S().setupComplete) throw new Error("setup: finalizeSetup が終わらなかった");
  // 準備中に予約されたタイマー（コイン画面の演出、cpuFirstTurn の予約など）は捨てる。
  // cpuFirstTurn は実行環境の中で何もしない関数に差し替えてある（第15.1節）。
  for (let i = 0; i < 1000 && ctrl.queue.length; i++) {
    const q = ctrl.queue;
    ctrl.queue = [];
    q.forEach((f) => f());
  }
  const placement = {};
  for (const k of ["you", "cpu"]) {
    const sd = S()[k];
    placement[k] = { active: sd.active && sd.active.name, bench: sd.bench.map((p) => p.name) };
  }
  return {
    coinWinner,
    firstPlayer,
    firstChosenBy,
    mulligans: { you: S().setup.mulliganYou, cpu: S().setup.mulliganCpu },
    extra: { you: S().setup.extraYou, cpu: S().setup.extraCpu },
    placement,
  };
}

export function installSetupHelpers(win) {
  runIn(win, SETUP_HELPERS, "selfplay-setup-helpers.js");
}
