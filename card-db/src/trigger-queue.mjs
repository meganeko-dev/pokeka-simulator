// 誘発効果の最小キュー。
//
// seed に登録した効果（trigger 付き行動定義）を、対応するイベントの後に
// 解決窓ごとに一度だけ実行する。サイド取得後の効果は
// trigger: { type: "on_prize_taken", window: "afterPrizeTaken" } として登録し、
// "prize_taken" イベントの後に afterPrizeTaken 窓で実行される。

import { validateTrigger } from "./validator.mjs";

// 発生イベント名 → trigger.type
const EVENT_TO_TRIGGER_TYPE = {
  prize_taken: "on_prize_taken",
  damaged: "on_damaged",
  knocked_out: "on_knocked_out",
  evolved: "on_evolve",
  played: "on_play",
  turn_started: "turn_start",
  turn_ended: "turn_end",
  pokemon_checkup: "pokemon_checkup",
  // バトル場からベンチにもどったとき（v1.2.8で追加）。
  returned_to_bench: "on_return_to_bench",
};

export function createTriggerQueue() {
  const registered = [];
  const queue = [];
  let sequence = 0;

  return {
    // seed の行動定義を登録する。trigger が不正なら登録を拒否する。
    register(action) {
      if (!action || typeof action !== "object" || action.trigger === undefined) {
        throw new Error("trigger を持つ行動定義でなければならない");
      }
      const result = validateTrigger(action.trigger);
      if (!result.ok) {
        throw new Error(
          `trigger が不正: ${result.errors.map((e) => `${e.path}: ${e.message}`).join("; ")}`,
        );
      }
      registered.push(action);
      return action;
    },

    // イベントを発生させる。対応する trigger の効果を解決窓付きでキューに入れる。
    // この時点ではまだ実行しない。
    emit(eventType, payload = {}) {
      const triggerType = EVENT_TO_TRIGGER_TYPE[eventType] ?? eventType;
      const enqueued = [];
      for (const action of registered) {
        if (action.trigger.type === triggerType) {
          const entry = {
            action,
            window: action.trigger.window,
            eventType,
            payload,
            sequence: sequence++,
          };
          queue.push(entry);
          enqueued.push(entry);
        }
      }
      return enqueued;
    },

    pending(window) {
      return queue.filter((entry) => window === undefined || entry.window === window);
    },

    // 指定した解決窓の効果を発生順に一度だけ実行し、キューから取り除く。
    // 同じ窓をもう一度 drain しても再実行されない。
    drainWindow(window, handler) {
      const targets = queue
        .filter((entry) => entry.window === window)
        .sort((a, b) => a.sequence - b.sequence);
      for (const entry of targets) {
        queue.splice(queue.indexOf(entry), 1);
        handler(entry.action, entry);
      }
      return targets;
    },
  };
}
