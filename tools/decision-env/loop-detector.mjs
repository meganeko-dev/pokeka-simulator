// 無限ループの検出（WP-1B B1。仕様書 第2.9節）
// 判断環境が自動処理を進めるあいだ、次のどれかで打ち切りを返す。
//   timerLimit          自動の処理（タイマー）の回数が上限を超えた
//   turnLimit           番の数が上限を超えた
//   stateCycle          判断を挟まずに、前に出た状態の指紋がもう一度出た（A→B→A）
//   sameStateRepeat     判断を挟まずに、同じ指紋が続けて上限を超えて出た（何もしない処理の空回り）
//   decisionCycle       同じ状態で同じ候補を選ぶことが、上限を超えた
// 仕様書は「同じ指紋が判断を挟まずに2回出たら止める」とした。実測（主対面4試合、454回の処理）では、
// 何もしない処理（演出の待ちなど）で同じ指紋が続けて出ることが83回あり、前の状態に戻ることは0回だった。
// そこで、続けて同じ指紋は上限（初期値50）まで許し、前の状態に戻ることは2回目で止める。
// 行動数の上限（actionLimit、turnActionLimit）は自己対戦の match.mjs がすでに見ているので、ここでは見ない。
// 50回（sameStateRepeatLimit、decisionRepeatLimit）は初期値。普通の処理がこれを超えることが実測で分かったら、理由と実測を添えて変える。

export const LOOP_DEFAULTS = Object.freeze({
  timerLimit: 200000,
  turnLimit: 80,
  sameStateRepeatLimit: 50,
  decisionRepeatLimit: 50,
});

export class LoopDetector {
  constructor(limits = {}) {
    this.limits = { ...LOOP_DEFAULTS, ...limits };
    this.timer = 0;
    this.decisionCounts = new Map();
    this.resetSinceDecision();
  }
  resetSinceDecision() {
    this.seen = new Set();
    this.last = null;
    this.sameRun = 0;
  }
  /** 自動の処理を1回進めた後に呼ぶ。止めるなら {reason, detail} を返す */
  onPump(fp, turn) {
    this.timer++;
    if (this.timer > this.limits.timerLimit) return { reason: "timerLimit", detail: `処理 ${this.timer} 回` };
    if (turn != null && turn > this.limits.turnLimit) return { reason: "turnLimit", detail: `turn=${turn}` };
    if (fp === this.last) {
      this.sameRun++;
      if (this.sameRun > this.limits.sameStateRepeatLimit) return { reason: "sameStateRepeat", detail: `同じ指紋が ${this.sameRun + 1} 回続いた` };
      return null;
    }
    this.sameRun = 0;
    if (this.seen.has(fp)) return { reason: "stateCycle", detail: "判断を挟まずに前の状態に戻った" };
    this.seen.add(fp);
    this.last = fp;
    return null;
  }
  /** 判断があったときに呼ぶ（影の記録の判断を含む）。chosenKey は選んだものの要約 */
  onDecision(fp, chosenKey) {
    this.resetSinceDecision();
    const k = fp + "|" + chosenKey;
    const n = (this.decisionCounts.get(k) || 0) + 1;
    this.decisionCounts.set(k, n);
    if (n > this.limits.decisionRepeatLimit) return { reason: "decisionCycle", detail: `同じ状態で同じ選択が ${n} 回` };
    return null;
  }
}
