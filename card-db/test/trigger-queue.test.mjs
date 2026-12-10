import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTriggerQueue } from "../src/trigger-queue.mjs";
import { validateSeedExample } from "../src/validator.mjs";

const seed = JSON.parse(
  readFileSync(new URL("../seed/chapter8-examples.json", import.meta.url), "utf8"),
);

test("seedに登録した on_prize_taken / afterPrizeTaken の効果が、サイド取得イベントの後に一度だけ実行される", () => {
  const prizeAction = seed.examples.find((example) => example.id === "review-on-prize-taken");
  assert.ok(prizeAction);
  assert.equal(validateSeedExample(prizeAction).ok, true);
  assert.deepEqual(prizeAction.trigger, { type: "on_prize_taken", window: "afterPrizeTaken" });

  const queue = createTriggerQueue();
  queue.register(prizeAction);

  const executed = [];
  // サイド取得イベントの前は実行されない。
  queue.drainWindow("afterPrizeTaken", (action) => executed.push(action.id));
  assert.deepEqual(executed, []);

  // イベント発生だけではまだ実行されず、afterPrizeTaken 窓で実行される。
  queue.emit("prize_taken", { player: "self", count: 1 });
  assert.deepEqual(executed, []);
  assert.equal(queue.pending("afterPrizeTaken").length, 1);

  queue.drainWindow("afterPrizeTaken", (action) => executed.push(action.id));
  assert.deepEqual(executed, ["review-on-prize-taken"]);

  // 同じ窓をもう一度 drain しても再実行されない（一度だけ）。
  queue.drainWindow("afterPrizeTaken", (action) => executed.push(action.id));
  assert.deepEqual(executed, ["review-on-prize-taken"]);
  assert.equal(queue.pending().length, 0);
});

test("不正な trigger の登録は拒否される", () => {
  const queue = createTriggerQueue();
  assert.throws(() =>
    queue.register({
      id: "bad",
      trigger: { type: "on_prize_taken", window: "immediate" },
      effectProgram: { schemaVersion: 1, steps: [] },
    }),
  );
});
