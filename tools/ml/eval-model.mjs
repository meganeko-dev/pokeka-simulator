// WP-2 教師比較（準備文書 第6節）。モデル 対 教師 と、同じシードの 教師 対 教師 を回し、対にした勝率の差を出す。
//   node tools/ml/eval-model.mjs --model weights.json --a crustle-v1 --b basicbox-v3 --look on --seed-start 700000 --seed-end 700499 --out x.jsonl
// モデルは "you" の側だけを指す（先読みなし）。4通り: デッキA が you 側か（＝モデルがデッキA か B か）× 先攻。もう片方は教師（--look の先読み）。
// 対照: 同じ設定・同じシードの普通の自己対戦（教師どうし）での you 側の勝ち。差 = モデルの勝ち − 教師の勝ち。
// 時間切れの試合は、同じシードで最大2回まで流し直す（機械が止まったときのため。回数は記録する）。合法の外は選ばない。
// 切り分け（WP2-DIAG-1）: --teacher-kinds a,b:c は、その種別（kind か kind:subtype）の you 側の判断だけ教師の手（teacherPick）を指す。
// --teacher-kinds-not a,b は、挙げた種別以外を教師が指す。--no-teacher は教師どうしの試合を回さない（同じシードの別の行を対照にする）。
// 切り分け（WP2-DIAG-2）: --teacher-action-groups attack,trainer は、you 側の番の行動でモデルの手が教師と違い、教師の手かモデルの手の
// どちらかがその群（ACTION_GROUPS）のときだけ教師の手を指す。数は taken の action:群 に入る。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { jobFactory, VARIANTS } from "../decision-env/jobs.mjs";
import { isEvalSeed } from "../decision-env/record.mjs";
import * as F from "./features.mjs";
import { loadModel, scoreCandidates, pickIndex } from "./model.mjs";

const youWin = (o) => (o.status !== "ok" ? null : o.winner === "you" ? 1 : o.winner === "cpu" ? 0 : 0.5);

/** 種別 k（kind か kind:subtype）を教師が指すか。kinds は kind か kind:subtype の並び */
export function takeoverMatcher({ only = null, not = null } = {}) {
  const hit = (list, kind, sub) => list.includes(kind) || (!!sub && list.includes(kind + ":" + sub));
  if (only && not) throw new Error("--teacher-kinds と --teacher-kinds-not は一緒に使えない");
  if (only) return (kind, sub) => hit(only, kind, sub);
  if (not) return (kind, sub) => !hit(not, kind, sub);
  return () => false;
}

/** 番の行動の候補ID を、切り分け（WP2-DIAG-2）の群に分ける */
export const ACTION_GROUPS = ["attack", "attachEnergy", "trainer", "evolve", "retreat", "endTurn", "other"];
export function actionGroupOf(candidateId) {
  const t = String(candidateId).split(":")[0];
  if (t === "playTrainer") return "trainer";
  if (["attack", "attachEnergy", "evolve", "retreat", "endTurn"].includes(t)) return t;
  return "other"; // playBasic・attachTool・useAbility・useHandAbility・useGrantedAction
}

export async function evalRange({ root, model, a, b, look, seedStart, seedEnd, out, onGame, takeover = () => false, actionGroups = null, noTeacher = false }) {
  const loaded = loadSources(root);
  const V = F.buildVocab(root);
  const M = loadModel(model, V);
  const mk = jobFactory(root, loaded, a, b, look);
  const env = createDecisionEnv({ root });
  const w = fs.createWriteStream(out, { flags: "a" });
  const playModel = (job) => {
    env.start({ ...job, effectOrder: "stable" });
    let d = env.advanceUntilDecision();
    const agree = {}, n = {}, taken = {};
    let decisions = 0;
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.actor === "you" && takeover(d.kind, d.subtype)) {
        const k = d.kind + (d.subtype ? ":" + d.subtype : "");
        taken[k] = (taken[k] || 0) + 1;
      } else if (d.actor === "you") {
        const e = F.encodeDecision(d, V);
        const i = pickIndex(scoreCandidates(M, e));
        if (i < 0) throw new Error("合法な候補が無い");
        const mp = d.candidates[i].candidateId;
        const g = actionGroups && d.kind === "action" && mp !== d.teacherPick
          ? [actionGroupOf(d.teacherPick), actionGroupOf(mp)].find((x) => actionGroups.includes(x)) : null;
        if (g) {
          const k = "action:" + g;
          taken[k] = (taken[k] || 0) + 1;
        } else {
          pick = mp;
          const k = d.kind + (d.subtype ? ":" + d.subtype : "");
          n[k] = (n[k] || 0) + 1; if (pick === d.teacherPick) agree[k] = (agree[k] || 0) + 1;
          decisions++;
        }
      }
      const r = env.submit(d.decisionId, pick);
      if (!r.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(r).slice(0, 300));
      d = r.next;
    }
    return { o: d.result ? d.result.out : { status: "failed", failure: d.reason }, agree, n, taken, decisions, subs: env.substitutions };
  };
  try {
    for (let s = seedStart; s <= seedEnd; s++) {
      for (const [aSide, first] of VARIANTS) {
        const job = mk(s, aSide, first);
        let base, retriesT = 0;
        for (;;) { if (noTeacher) break; base = playMatch({ ...job, loaded }); if (base.status === "ok" || base.failure !== "timeLimit" || retriesT >= 2) break; retriesT++; }
        let m, retriesM = 0;
        for (;;) { m = playModel(job); if (m.o.status === "ok" || m.o.failure !== "timeLimit" || retriesM >= 2) break; retriesM++; }
        const row = { a, b, look, seed: s, aSide, first, modelDeck: aSide === "you" ? "A" : "B",
          teacher: noTeacher ? null : { status: base.status, failure: base.failure || null, youWin: youWin(base), turns: base.turns, primary: base.primary, retries: retriesT },
          model: { status: m.o.status, failure: m.o.failure || null, youWin: youWin(m.o), turns: m.o.turns, primary: m.o.primary, retries: retriesM,
            decisions: m.decisions, agree: m.agree, n: m.n, taken: m.taken, substitutions: m.subs } };
        w.write(JSON.stringify(row) + "\n");
        if (onGame) onGame(row);
      }
    }
  } finally {
    env.close();
    await new Promise((r) => w.end(r));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const seedStart = +arg("seed-start"), seedEnd = +arg("seed-end");
  const t0 = Date.now();
  let n = 0;
  const list = (k) => (arg(k) ? arg(k).split(",").filter(Boolean) : null);
  const takeover = takeoverMatcher({ only: list("teacher-kinds"), not: list("teacher-kinds-not") });
  const actionGroups = list("teacher-action-groups");
  if (actionGroups) { for (const g of actionGroups) if (!ACTION_GROUPS.includes(g)) throw new Error("知らない群: " + g); if (list("teacher-kinds") || list("teacher-kinds-not")) throw new Error("--teacher-action-groups は種別の指定と一緒に使えない"); }
  await evalRange({ takeover, actionGroups, noTeacher: process.argv.includes("--no-teacher"), root, model: arg("model"), a: arg("a"), b: arg("b"), look: arg("look", "on") === "on", seedStart, seedEnd, out: arg("out"),
    onGame: () => { if (++n % 100 === 0) process.stderr.write(`${n} games ${Math.round((Date.now() - t0) / 1000)}s\n`); } });
  console.log(JSON.stringify({ games: n, ms: Date.now() - t0, evalSeeds: isEvalSeed(seedStart) }));
}
