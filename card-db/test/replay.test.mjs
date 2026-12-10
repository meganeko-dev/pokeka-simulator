import { test } from "node:test";
import assert from "node:assert/strict";
import { restoreReplayPackage, snapshotAt } from "../src/replay.mjs";

// シアノ使用を含む試合の再現パッケージ（初期状態＋宣言的状態差分）。
// 旧 customHandler は利用できない条件で復元する。
function makeDiffPackage() {
  const beforeCyrano = {
    turn: 3,
    players: {
      self: {
        hand: ["シアノ", "基本草エネルギー"],
        prizesRemaining: 4,
        deck: ["ポケモンexA", "ポケモンexB", "グッズA", "次のドロー札"],
      },
      opponent: {
        hand: ["相手の手札1", "相手の手札2"],
        prizesRemaining: 5,
        deck: ["相手の山札1"],
      },
    },
  };
  return {
    schemaVersion: 1,
    engineVersion: "prototype-0",
    rng: { algorithm: "mulberry32", version: 1, seed: 42 },
    customHandlers: [{ name: "legacyCyranoHandler", version: "old-1" }],
    actionsText: [
      "ターン3 自分",
      "シアノを使った",
      "ポケモンexA、ポケモンexBを公開して手札に加えた",
      "山札を切った",
      "番を終えた",
      "ターン4 自分",
      "グッズAを引いた",
    ].join("\n"),
    boardRestore: {
      kind: "initialPlusDiffs",
      stateDiffSchemaVersion: 1,
      initialState: beforeCyrano,
      diffs: [
        {
          operationIndex: 0,
          label: "beforeCyrano",
          diff: [],
        },
        {
          operationIndex: 1,
          label: "afterCyrano",
          diff: [
            {
              op: "set",
              path: ["players", "self", "hand"],
              value: ["基本草エネルギー", "ポケモンexA", "ポケモンexB"],
            },
            {
              op: "set",
              path: ["players", "self", "deck"],
              value: ["グッズA", "次のドロー札"],
            },
          ],
        },
        {
          operationIndex: 2,
          label: "afterNextDraw",
          diff: [
            { op: "set", path: ["turn"], value: 4 },
            {
              op: "set",
              path: ["players", "self", "hand"],
              value: ["基本草エネルギー", "ポケモンexA", "ポケモンexB", "グッズA"],
            },
            {
              op: "set",
              path: ["players", "self", "deck"],
              value: ["次のドロー札"],
            },
          ],
        },
      ],
    },
  };
}

test("旧customHandlerなしで、シアノ使用直前の両手札・残りサイド・使用後の次のドロー・actions.txtが一致する", () => {
  const replayPackage = makeDiffPackage();
  // 空の端末: 利用できる customHandler はない。
  const restored = restoreReplayPackage(replayPackage, { availableCustomHandlers: [] });

  assert.equal(restored.restoredWithoutCustomHandler, true);
  assert.equal(restored.warnings.length, 1);

  const before = snapshotAt(restored, "beforeCyrano").state;
  assert.deepEqual(before.players.self.hand, ["シアノ", "基本草エネルギー"]);
  assert.deepEqual(before.players.opponent.hand, ["相手の手札1", "相手の手札2"]);
  assert.equal(before.players.self.prizesRemaining, 4);
  assert.equal(before.players.opponent.prizesRemaining, 5);

  const after = snapshotAt(restored, "afterCyrano").state;
  // 使用後の次のドローは、復元した山札の先頭と一致する。
  assert.equal(after.players.self.deck[0], "グッズA");
  const afterDraw = snapshotAt(restored, "afterNextDraw").state;
  assert.ok(afterDraw.players.self.hand.includes("グッズA"));

  assert.equal(restored.actionsText, replayPackage.actionsText);
});

test("各操作時点のスナップショット列からも復元できる", () => {
  const replayPackage = {
    schemaVersion: 1,
    customHandlers: [{ name: "legacyHandler", version: "old-1" }],
    actionsText: "シアノを使った\n公開0枚\n山札を切った",
    boardRestore: {
      kind: "snapshots",
      snapshots: [
        {
          operationIndex: 0,
          label: "beforeCyrano",
          state: {
            players: {
              self: { hand: ["シアノ"], prizesRemaining: 6, deck: ["次のドロー札"] },
              opponent: { hand: [], prizesRemaining: 6, deck: [] },
            },
          },
        },
        {
          operationIndex: 1,
          label: "afterCyrano",
          state: {
            players: {
              self: { hand: [], prizesRemaining: 6, deck: ["次のドロー札"] },
              opponent: { hand: [], prizesRemaining: 6, deck: [] },
            },
          },
        },
      ],
    },
  };
  const restored = restoreReplayPackage(replayPackage, { availableCustomHandlers: [] });
  assert.equal(snapshotAt(restored, "beforeCyrano").state.players.self.hand[0], "シアノ");
  assert.equal(snapshotAt(restored, "afterCyrano").state.players.self.deck[0], "次のドロー札");
  assert.equal(restored.actionsText, replayPackage.actionsText);
});

test("初期状態だけのパッケージは不完全として拒否される（警告表示だけでは合格にしない）", () => {
  const replayPackage = {
    schemaVersion: 1,
    customHandlers: [{ name: "legacyHandler", version: "old-1" }],
    actionsText: "シアノを使った",
    boardRestore: {
      kind: "initialOnly",
      initialState: { players: { self: { hand: ["シアノ"] }, opponent: { hand: [] } } },
    },
  };
  assert.throws(
    () => restoreReplayPackage(replayPackage, { availableCustomHandlers: [] }),
    /初期状態だけでは復元できない/,
  );
});
