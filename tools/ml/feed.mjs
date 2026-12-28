// 記録（シャード）を読み、特徴量のバッチを標準出力に流す（Python の学習が読む）。
//   node tools/ml/feed.mjs --shards a.rec.zst,b.rec.zst --batch 512 --seed 1 [--epochs 1] [--buffer 30000] [--no-shuffle] [--keep-seed-mod 2 --keep-seed-rem 0]
// 学習から外す物: 失敗した試合（時間切れ等）の判断、合法な候補が1つ以下の判断、教師の手への置き換えがある判断。
// バッチの形（リトルエンディアン）: int32 の頭 [MAGIC, B, K]、続けて下の順の配列（features.mjs の大きさ）。
//   slotF f32[B,18,32] slotIdx i16[B,36] globalF f32[B,40] ctxF f32[B,26] idx i16[B,2] bags i16[B,228]
//   candF f32[B,K,44] candIdx i16[B,K,2] legal u8[B,K] label i16[B] kind i16[B] grp i16[B]（教師の手の番の行動の群、action-groups.mjs の番号。action 以外は -1）
//   val f32[B]（その判断を指した側から見た試合の結果。勝ち +1・負け −1・引き分け 0。案4 段4A） prog f32[B]（試合の中の判断の位置 0〜1、確認の区分け用）
//   oldlp f32[B] adv f32[B] ret f32[B]（PPO の記録だけ。集めたときの選んだ確率の対数、GAE の利得、価値の目標。ほかの記録は0）
// PPO の記録（ppo-collect.mjs。試合の行に ppo: {lp, v} がある）: 指した側ごとに判断を順に並べ、報酬は試合の終わりの結果だけ（γ = 1）、
//   GAE（λ = --gae-lambda、既定 0.95）で adv を出す。ret = adv + 集めたときの価値。
// 最後に MAGIC, 0, 0 の頭（終わりの印）と、標準エラーに数の要約（JSON）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";
import * as F from "./features.mjs";
import { ACTION_GROUPS, actionGroupOf } from "./action-groups.mjs";
import { hashOf } from "../decision-env/observation.mjs";
import { sha256, hash8 } from "../decision-env/record-format.mjs";
import { selectionStage } from "../decision-env/selection.mjs";
import { distSaved } from "./series-seed.mjs";
import { cardSets, scanDecision } from "./card-scan.mjs";
import { hiddenProblems } from "./hidden-scan.mjs";

export const MAGIC = 0x57503242;

function rng(seed) { let x = seed >>> 0 || 1; return () => ((x ^= x << 13), (x ^= x >>> 17), (x ^= x << 5), (x >>> 0) / 4294967296); }

/**
 * 記録の判断1つが壊れていないか。問題の名前の並びを返す（空なら良い）。観測と候補のハッシュは、書いたときの値と比べる。
 * 合法マスク・やめるの有無・残り枚数は、選ぶ枚数の決まりと選択済みから、判断環境と同じ関数で作り直して比べる。
 * prev（同じ試合の、記録の1つ前の判断）があれば、複数選択の段階が前の段階に続いているかも見る（間に、選ぶ余地が無くて記録しない段階があれば比べられない）
 */
export function recordProblems(d, prev = null) {
  const bad = [], ids = new Set(d.candidates.map((c) => c.candidateId));
  if (ids.size !== d.candidates.length) bad.push("duplicateCandidate");
  if (d.legalMask.length !== d.candidates.length) bad.push("maskLength");
  if (hash8(hashOf(d.observation)) !== d.observationHash) bad.push("observationHash");
  if (hash8(sha256(JSON.stringify(d.candidates.map(({ candidateId, kind, payload, count }) => ({ candidateId, kind, payload, count }))))) !== d.candidatesHash) bad.push("candidatesHash");
  if (!Array.isArray(d.selectedSoFar) || d.selectedSoFar.some((x) => !ids.has(x))) bad.push("selectedSoFar");
  const sc = (d.observation.decision || {}).selectionConstraints;
  if (!sc) bad.push("selectionConstraints");
  else {
    if (JSON.stringify((d.observation.decision || {}).selectedSoFar) !== JSON.stringify(d.selectedSoFar)) bad.push("selectedSoFarObservation");
    const s = selectionStage({ ...d, observation: null, selectionConstraints: sc, candidates: d.candidates.filter((c) => c.candidateId !== "STOP") }, d.selectedSoFar);
    if (s.candidates.length !== d.candidates.length || s.candidates.some((c, i) => c.candidateId !== d.candidates[i].candidateId)) bad.push("stopCandidate");
    else {
      if (s.legalMask.some((x, i) => x !== d.legalMask[i])) bad.push("legalMask");
      if (s.candidates.some((c, i) => (c.payload || {}).remaining !== (d.candidates[i].payload || {}).remaining)) bad.push("remaining");
    }
  }
  if (!d.legalMask.some(Boolean)) bad.push("noLegal");
  if (!d.legalMask[d.teacherIndex]) bad.push("illegalPick");
  if (prev && d.selectedSoFar.length && d.seq === prev.seq + 1) {
    const p = prev.candidates[prev.teacherIndex], want = [...prev.selectedSoFar, p && p.candidateId];
    if (prev.kind !== d.kind || prev.actor !== d.actor || JSON.stringify(want) !== JSON.stringify(d.selectedSoFar)) bad.push("stageOrder");
  }
  return bad;
}

/** 1試合の判断（指した側・集めたときの価値・結果 val を持つ）に、指した側ごとの GAE の adv と ret を付ける */
export function addGae(list, lambda) {
  const bySide = new Map();
  for (const e of list) { if (!bySide.has(e.actor)) bySide.set(e.actor, []); bySide.get(e.actor).push(e); }
  for (const traj of bySide.values()) {
    let next = 0, adv = 0; // 最後の判断の次は終わり（価値0、報酬＝結果）
    for (let t = traj.length - 1; t >= 0; t--) {
      const e = traj[t], r = (t === traj.length - 1 ? e.val : 0) - (e.pen || 0); // pen: その判断の罰（WP2-TRAIN-5 の D。勝敗とは別に記録したもの）
      const delta = r + next - e.oldv;
      adv = delta + lambda * adv;
      e.adv = adv; e.ret = adv + e.oldv; next = e.oldv;
    }
  }
}

/** 1つのシャードから、使う判断を符号化して順に返す（試合ごとにまとめ、失敗した試合は捨てる） */
export async function* usableDecisions(file, V, stats, keep = null, { lambda = 0.95, extra = false, verify = false } = {}) {
  let pending = [], prev = null, rows = 0, games = 0, ended = false; const cards = verify ? cardSets(V) : null;
  const problem = (k) => { stats.problems ??= {}; stats.problems[k] = (stats.problems[k] || 0) + 1; };
  const encode = (d) => {
    const e = F.encodeDecision(d, V);
    if (extra) e.x = e.extra;
    // 正解が合法な候補でない判断は外す（DAgger で1件あった。教師の選択が空で STOP が候補に無い choosePokemon。WP2-TRAIN-2）
    if (!(e.label >= 0 && e.legal[e.label])) { stats.badLabel = (stats.badLabel || 0) + 1; return null; }
    e.grp = d.kind === "action" ? ACTION_GROUPS.indexOf(actionGroupOf(d.candidates[e.label].candidateId)) : -1;
    e.actor = d.actor;
    return e;
  };
  for await (const r of readShard(file)) {
    if (r.type === "end") { ended = r.end.games === games && r.end.decisions === rows; if (!ended) throw new Error(`終わりの行の数が合わない（${file}: 試合 ${games}/${r.end.games}、判断 ${rows}/${r.end.decisions}）`); }
    if (r.type === "decision") {
      const d = r.decision; rows++;
      if (verify) { for (const k of recordProblems(d, prev)) problem(k); for (const k of scanDecision(d, cards)) problem("card:" + k); for (const k of hiddenProblems(d)) problem("hidden:" + k); prev = d; }
      const nLegal = d.legalMask.reduce((s, x) => s + (x ? 1 : 0), 0);
      if (nLegal <= 1) { stats.single++; continue; }
      if (d.fallback) { stats.fallback++; continue; }
      if (keep) { pending.push(d); continue; } // 使う試合かは、試合の行を読むまで分からない。使わない試合を符号化しない
      const e = encode(d);
      if (e) pending.push(e);
    } else if (r.type === "game") {
      games++; prev = null;
      const ok = r.game.result && r.game.result.status === "ok" && !r.game.substitutions;
      if (keep && !keep(r.game, games - 1)) { stats.skippedGames = (stats.skippedGames || 0) + 1; pending = []; continue; }
      if (ok) {
        if (keep) pending = pending.map(encode).filter(Boolean);
        stats.games++;
        const w = r.game.result.winner;
        for (let i = 0; i < pending.length; i++) {
          const e = pending[i];
          e.val = w ? (w === e.actor ? 1 : -1) : 0;
          e.prog = pending.length > 1 ? i / (pending.length - 1) : 0;
        }
        const ppo = r.game.ppo;
        if (ppo) {
          if (ppo.lp.length !== pending.length) throw new Error(`PPO の記録の数が判断の数と合わない: ${ppo.lp.length} 対 ${pending.length}（${r.game.gameId}）`);
          // JSON は有限でない値を null にし、Float32Array は null を 0 にする。0 として学ばないよう、ここで止める
          if (ppo.v.length !== ppo.lp.length || [...ppo.lp, ...ppo.v].some((x) => typeof x !== "number" || !Number.isFinite(x)) || ppo.lp.some((x) => x > 0)) throw new Error(`PPO の記録に、有限でないか正しくない確率・価値がある（${r.game.gameId}）`);
          pending.forEach((e, i) => { e.oldlp = ppo.lp[i]; e.oldv = ppo.v[i]; });
          for (const [i, row] of ppo.dist || []) {
            const e = pending[i];
            if (!e || e.dist || row.length !== e.C || row.some((x, j) => (x === null) === !!e.legal[j] || (x !== null && !Number.isFinite(x)))) { problem("legalSet"); continue; }
            e.dist = row; stats.dists = (stats.dists || 0) + 1;
          }
          if (verify && r.game.series) pending.forEach((e, i) => { if (distSaved(r.game.index, i) !== !!e.dist) problem("distMissing"); }); // 残すと決めた判断の全部に、分布があるか
          for (const [i, amount] of ppo.pen || []) {
            if (!pending[i] || pending[i].pen || !(amount > 0)) throw new Error(`罰の付け先が正しくない（${r.game.gameId} の ${i}）`);
            pending[i].pen = amount; stats.penalties = (stats.penalties || 0) + 1;
          }
          addGae(pending, lambda);
        }
        const hold = r.game.seed % 20 === 0; stats[hold ? "holdGames" : "otherGames"] = (stats[hold ? "holdGames" : "otherGames"] || 0) + 1;
        for (const e of pending) yield e;
      } else { stats.droppedGames++; stats.droppedDecisions += pending.length; }
      pending = [];
    }
  }
  if (!ended) throw new Error("終わりの行が無い（書きかけの記録）: " + file);
}

export function packBatch(list, extra = false, check = false, distill = false) {
  const B = list.length, K = Math.max(...list.map((e) => e.C));
  const parts = [];
  const head = new Int32Array([MAGIC, B, K]); parts.push(head);
  const cat = (T, per, get) => { const a = new T(B * per); list.forEach((e, i) => a.set(get(e), i * per)); parts.push(a); };
  cat(Float32Array, F.N_SLOTS * F.SLOT_F, (e) => e.slotF);
  cat(Int16Array, F.N_SLOTS * 2, (e) => e.slotIdx);
  cat(Float32Array, F.GLOBAL_F, (e) => e.globalF);
  cat(Float32Array, F.CTX_F, (e) => e.ctxF);
  cat(Int16Array, 2, (e) => e.idx);
  cat(Int16Array, F.BAG_LEN, (e) => e.bags);
  cat(Float32Array, K * F.CAND_F, (e) => e.candF);
  cat(Int16Array, K * 2, (e) => e.candIdx);
  if (extra) { cat(Float32Array, F.GLOBAL2_F, (e) => e.x.globalX); cat(Float32Array, K * F.CAND2_F, (e) => e.x.candX); }
  cat(Uint8Array, K, (e) => e.legal);
  parts.push(Int16Array.from(list, (e) => e.label));
  parts.push(Int16Array.from(list, (e) => e.kind));
  parts.push(Int16Array.from(list, (e) => e.grp ?? -1));
  parts.push(Float32Array.from(list, (e) => e.val ?? 0));
  parts.push(Float32Array.from(list, (e) => e.prog ?? 0));
  parts.push(Float32Array.from(list, (e) => e.oldlp ?? 0));
  parts.push(Float32Array.from(list, (e) => e.adv ?? 0));
  parts.push(Float32Array.from(list, (e) => e.ret ?? 0));
  // 検査だけ: 集めたときの、合法な候補全部の確率の対数（無い所は NaN）と、集めたときの価値
  if (check) {
    const a = new Float32Array(B * K).fill(NaN); list.forEach((e, i) => { if (e.dist) e.dist.forEach((x, j) => { if (x !== null) a[i * K + j] = x; }); });
    parts.push(a, Float32Array.from(list, (e) => e.oldv ?? NaN));
  }
  // 蒸留: 生成した方策の番号（distill-manifest.json の files の番号）と、そのときの価値。確率は上の oldlp、指した手は label、勝敗は val
  if (distill) parts.push(Int16Array.from(list, (e) => e.gen), Float32Array.from(list, (e) => e.oldv ?? NaN));
  return Buffer.concat(parts.map((a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const shards = arg("shards").split(",").filter(Boolean);
  const B = +arg("batch", 512), epochs = +arg("epochs", 1), bufMax = +arg("buffer", 30000), shuffle = !process.argv.includes("--no-shuffle") && !process.argv.includes("--check");
  const rand = rng(+arg("seed", 1));
  // データ量の確認（WP2-TRAIN-3）: --keep-seed-mod M は、シード % M が --keep-seed-rem（既定0）の試合だけ使う（4通りはまとめて残るか外れる）
  const km = +arg("keep-seed-mod", 0), kr = +arg("keep-seed-rem", 0);
  // 蒸留: --hold-seed-mod 20 --hold-part train|val。シード % 20 が 0 の試合は確認用（全部の学習を通して同じ分け方）
  const hm = +arg("hold-seed-mod", 0), part = arg("hold-part", "train");
  if (hm > 0 && !["train", "val"].includes(part)) throw new Error("--hold-part は train か val");
  const keep = hm > 0 ? (g) => (g.seed % hm === 0) === (part === "val") : km > 0 ? (g) => ((g.seed % km) + km) % km === kr : null;
  const lambda = +arg("gae-lambda", 0.95);
  const extra = process.argv.includes("--extra"); // 版2の追加の特徴量も流す
  const check = process.argv.includes("--check"); // 学ぶ前の一致の検査。順番どおりに、検査用の値を足して流す
  const distill = arg("distill") ? JSON.parse(fs.readFileSync(arg("distill"), "utf8")) : null; // 蒸留の一覧。一覧に無いファイルは読まない
  if (distill && hm !== 20) throw new Error("蒸留では --hold-seed-mod 20 が要る");
  const genOf = (f) => { const i = distill.files.findIndex((x) => path.resolve(f).endsWith("/" + x.file)); if (i < 0) throw new Error("蒸留の一覧に無い記録: " + f); return i; };
  // 蒸留では、別の系統と中身が全部同じ試合の2つ目以降（distill-exclude.json）を使わない
  const exText = distill ? fs.readFileSync(new URL("./distill-exclude.json", import.meta.url), "utf8") : null;
  const exclude = distill ? new Set(JSON.parse(exText).list.map((x) => `${x.file}#${x.index}#${x.seed}`)) : null;
  const V = F.buildVocab(root);
  const stats = { games: 0, droppedGames: 0, droppedDecisions: 0, single: 0, fallback: 0, emitted: 0, batches: 0, ...(distill ? { excludeSha256: sha256(exText) } : {}) };
  const out = process.stdout;
  const write = (buf) => new Promise((res) => (out.write(buf) ? res() : out.once("drain", res)));
  let buf = [];
  const flush = async (all) => {
    while (buf.length >= (all ? 1 : bufMax)) {
      const take = [];
      for (let i = 0; i < B && buf.length; i++) {
        const j = shuffle ? Math.floor(rand() * buf.length) : 0;
        take.push(buf[j]); if (shuffle) { buf[j] = buf[buf.length - 1]; buf.pop(); } else buf.shift();
      }
      await write(packBatch(take, extra, check, !!distill)); stats.emitted += take.length; stats.batches++;
      if (!all && buf.length < bufMax) break;
    }
  };
  for (let ep = 0; ep < epochs; ep++) {
    const order = shards.slice();
    if (shuffle) for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (const f of order) {
      const gen = distill ? genOf(f) : -1, name = distill && distill.files[gen].file;
      const use = !distill ? keep : (g, i) => { if (!keep(g)) return false; if (!exclude.has(`${name}#${i}#${g.seed}`)) return true; stats.excludedGames = (stats.excludedGames || 0) + 1; return false; };
      for await (const e of usableDecisions(f, V, stats, use, { lambda, extra, verify: check })) { e.release(); e.gen = gen; buf.push(e); if (buf.length >= bufMax + B) await flush(false); } // 並べ替えの待ち列には、元の観測を残さない
    }
  }
  await flush(true);
  await write(Buffer.from(new Int32Array([MAGIC, 0, 0]).buffer));
  process.stderr.write(JSON.stringify(stats) + "\n");
}
