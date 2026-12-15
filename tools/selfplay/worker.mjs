// 子スレッド：試合を1つずつ回す（設計メモ 第15.4節）。
// 親スレッドが実行時間を監視し、上限を超えたらこのスレッドを外から止める。
import { parentPort } from "node:worker_threads";
import { loadSources } from "./engine-host.mjs";
import { playMatch } from "./match.mjs";

let loaded = null;

parentPort.on("message", (msg) => {
  if (msg.type === "init") {
    loaded = loadSources(msg.root);
    parentPort.postMessage({ type: "ready", catalogHash: loaded.catalogHash, contentHash: loaded.contentHash, sourceHash: loaded.sourceHash });
    return;
  }
  if (msg.type === "play") {
    const job = msg.job;
    const out = playMatch({
      ...job,
      loaded,
      onProgress: (p) => parentPort.postMessage({ type: "progress", gameId: job.matchId, progress: p }),
    });
    parentPort.postMessage({ type: "result", gameId: job.matchId, out });
  }
});
