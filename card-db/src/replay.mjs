// 再現パッケージの最小試作（設計書9.2）。
//
// 盤面復元データは次のどちらかを必須とする:
// (a) 各操作時点の完全盤面スナップショットの列
// (b) 初期状態の完全盤面＋宣言的状態差分の列（差分形式の版を持つ）
// 初期状態だけのパッケージは不完全として拒否する。
// 旧 customHandler が利用できない条件でも、盤面復元データだけで
// 各操作時点の盤面と actions.txt を復元できることが合格条件であり、
// ハンドラ版不一致の警告表示だけでは合格にしない（警告は併せて返す）。

export const STATE_DIFF_SCHEMA_VERSION = 1;

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertSafePath(path) {
  if (!Array.isArray(path) || path.length === 0) {
    throw new Error("状態差分の path は空でない配列でなければならない");
  }
  for (const segment of path) {
    if (typeof segment !== "string" && !Number.isInteger(segment)) {
      throw new Error(`状態差分の path 要素が不正: ${String(segment)}`);
    }
    if (segment === "__proto__" || segment === "constructor" || segment === "prototype") {
      throw new Error(`状態差分の path に使えないキー: ${segment}`);
    }
  }
}

// 宣言的状態差分を適用する。効果解決や customHandler の再実行には依存しない。
// 差分 op: set（path の値を置換）/ remove（path のキーを削除）/ append（path の配列へ追加）
export function applyStateDiff(state, diff) {
  const next = deepClone(state);
  for (const operation of diff) {
    assertSafePath(operation.path);
    const parentPath = operation.path.slice(0, -1);
    const lastKey = operation.path[operation.path.length - 1];
    let parent = next;
    for (const segment of parentPath) {
      if (parent === null || typeof parent !== "object" || !(segment in parent)) {
        throw new Error(`状態差分の path が存在しない: ${operation.path.join(".")}`);
      }
      parent = parent[segment];
    }
    switch (operation.op) {
      case "set":
        parent[lastKey] = deepClone(operation.value);
        break;
      case "remove":
        if (Array.isArray(parent)) {
          parent.splice(lastKey, 1);
        } else {
          delete parent[lastKey];
        }
        break;
      case "append":
        if (!Array.isArray(parent[lastKey])) {
          throw new Error(`append 先が配列ではない: ${operation.path.join(".")}`);
        }
        parent[lastKey].push(deepClone(operation.value));
        break;
      default:
        throw new Error(`未知の状態差分 op: ${String(operation.op)}`);
    }
  }
  return next;
}

function restoreSnapshots(boardRestore) {
  if (!Array.isArray(boardRestore.snapshots) || boardRestore.snapshots.length === 0) {
    throw new Error("盤面復元データ (a) には snapshots の列が必須");
  }
  return boardRestore.snapshots.map((snapshot) => ({
    operationIndex: snapshot.operationIndex,
    label: snapshot.label,
    state: deepClone(snapshot.state),
  }));
}

function restoreFromDiffs(boardRestore) {
  if (boardRestore.stateDiffSchemaVersion !== STATE_DIFF_SCHEMA_VERSION) {
    throw new Error(
      `未対応の stateDiffSchemaVersion: ${String(boardRestore.stateDiffSchemaVersion)}`,
    );
  }
  if (boardRestore.initialState === undefined || !Array.isArray(boardRestore.diffs)) {
    throw new Error("盤面復元データ (b) には initialState と diffs の列が必須");
  }
  const snapshots = [
    { operationIndex: -1, label: "initial", state: deepClone(boardRestore.initialState) },
  ];
  let state = deepClone(boardRestore.initialState);
  for (const entry of boardRestore.diffs) {
    state = applyStateDiff(state, entry.diff);
    snapshots.push({
      operationIndex: entry.operationIndex,
      label: entry.label,
      state: deepClone(state),
    });
  }
  return snapshots;
}

/**
 * 再現パッケージを復元する。
 * availableCustomHandlers に旧ハンドラがなくても、盤面復元データから復元する。
 * ハンドラ不一致は warnings に入れるが、復元自体は盤面データで完結させる。
 */
export function restoreReplayPackage(replayPackage, { availableCustomHandlers = [] } = {}) {
  if (!replayPackage || typeof replayPackage !== "object") {
    throw new Error("再現パッケージがオブジェクトではない");
  }
  const boardRestore = replayPackage.boardRestore;
  if (!boardRestore || typeof boardRestore !== "object") {
    throw new Error("再現パッケージに盤面復元データ（boardRestore）がない");
  }
  let snapshots;
  if (boardRestore.kind === "snapshots") {
    snapshots = restoreSnapshots(boardRestore);
  } else if (boardRestore.kind === "initialPlusDiffs") {
    snapshots = restoreFromDiffs(boardRestore);
  } else {
    // 初期状態だけ（kind: "initialOnly" 等）は不完全として拒否する。
    throw new Error(
      `盤面復元データの kind が不正: ${String(boardRestore.kind)}（初期状態だけでは復元できない）`,
    );
  }
  if (typeof replayPackage.actionsText !== "string") {
    throw new Error("再現パッケージに actionsText がない");
  }

  const available = new Map(
    availableCustomHandlers.map((handler) => [handler.name, handler.version]),
  );
  const warnings = [];
  for (const handler of replayPackage.customHandlers ?? []) {
    if (available.get(handler.name) !== handler.version) {
      warnings.push(
        `customHandler "${handler.name}" の版 ${handler.version} が利用できないため、盤面復元データから復元した`,
      );
    }
  }

  return {
    snapshots,
    actionsText: replayPackage.actionsText,
    warnings,
    restoredWithoutCustomHandler: warnings.length > 0,
  };
}

export function snapshotAt(restored, labelOrOperationIndex) {
  const snapshot = restored.snapshots.find(
    (entry) => entry.label === labelOrOperationIndex || entry.operationIndex === labelOrOperationIndex,
  );
  if (!snapshot) {
    throw new Error(`スナップショットが見つからない: ${String(labelOrOperationIndex)}`);
  }
  return snapshot;
}
