// WP-2 教師データの生成。デッキの総当たり（同じデッキどうしを含む）の組ごとに決まったシードの区画を割り当て、
// record.mjs を並列のプロセスで回して、1シャード＝1区画の中のシード shardSeeds 個（×4通り）を書く。
//
//   node tools/decision-env/gen-teacher.mjs --decks a,b,c --look on --base 100000 --block 5000 \
//     --shard-seeds 1000 --shards 0-0 --jobs 8 --out-dir DIR [--verify-first-all] [--verify 40] [--dry-run]
//
// 組の番号 k は、デッキの並び順で (i, j)（i <= j）を並べた順。組 k のシャード s のシードは
//   base + k*block + s*shardSeeds 〜 その + shardSeeds - 1。
// 既に out がある（書き終わった）シャードは飛ばす（再開できる）。.part / .failed / .mismatch は使わない。
// 照合: --verify-first-all なら組0のシャード0は全試合、それ以外は先頭 --verify 試合を普通の自己対戦と照合する。
// 進み具合は DIR/manifest.jsonl に1シャード1行で足していく。
// --pairs-with ID: 組をそのデッキを含むものだけにする（番号 k は残った組の中で振り直す）。デッキを足すときの追加分に使う。
// --model weights.json: DAgger。you 側はモデルが指し、記録する正解は教師の手のまま（record.mjs の --model）。照合は使えない（--verify 0 にする）。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export function planShards({ decks, look, base, block, shardSeeds, shardFrom, shardTo, outDir, pairsWith = null }) {
  if (block % shardSeeds) throw new Error("block は shardSeeds の倍数にする");
  if (shardTo >= block / shardSeeds) throw new Error("シャードの番号が区画を越える");
  const pairs = [];
  for (let i = 0; i < decks.length; i++) for (let j = i; j < decks.length; j++) {
    if (pairsWith && decks[i] !== pairsWith && decks[j] !== pairsWith) continue;
    pairs.push([decks[i], decks[j]]);
  }
  if (pairsWith && !decks.includes(pairsWith)) throw new Error("--pairs-with のデッキが --decks に無い");
  const out = [];
  for (let s = shardFrom; s <= shardTo; s++) {
    pairs.forEach(([a, b], k) => {
      const seedStart = base + k * block + s * shardSeeds;
      out.push({ pair: k, shard: s, a, b, look, seedStart, seedEnd: seedStart + shardSeeds - 1,
        out: path.join(outDir, `${String(k).padStart(2, "0")}-${a}--${b}-${look}-${seedStart}.rec.zst`) });
    });
  }
  return { pairs, shards: out };
}

function runOne(sh, verify, level, allowEval, model) {
  return new Promise((resolve) => {
    const args = [path.join(here, "record.mjs"), "--a", sh.a, "--b", sh.b, "--look", sh.look,
      "--seed-start", String(sh.seedStart), "--seed-end", String(sh.seedEnd), "--out", sh.out, "--verify-plain", String(verify)];
    if (level != null) args.push("--level", String(level));
    if (allowEval) args.push("--allow-eval-seeds");
    if (model) args.push("--model", model);
    const t0 = Date.now();
    const p = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let so = "", se = "";
    p.stdout.on("data", (x) => (so += x));
    p.stderr.on("data", (x) => (se += x));
    p.on("close", (code) => resolve({ code, ms: Date.now() - t0, stdout: so.trim().slice(-2000), stderr: se.trim().slice(-2000) }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const decks = (arg("decks") || "").split(",").filter(Boolean);
  const [shardFrom, shardTo] = (arg("shards", "0-0")).split("-").map(Number);
  const outDir = arg("out-dir");
  if (!decks.length || !outDir) { console.error("使い方: --decks a,b,... --out-dir DIR [--look on] [--shards 0-0] [--jobs 8]"); process.exit(2); }
  const plan = planShards({ decks, look: arg("look", "on"), base: +arg("base", 100000), block: +arg("block", 5000),
    shardSeeds: +arg("shard-seeds", 1000), shardFrom, shardTo, outDir, pairsWith: arg("pairs-with", null) });
  const jobs = +arg("jobs", 8), verify = +arg("verify", 40), verifyFirstAll = process.argv.includes("--verify-first-all");
  const level = arg("level") != null ? +arg("level") : null;
  const allowEval = process.argv.includes("--allow-eval-seeds"); // 教師比較の一致率を測るための記録だけに使う
  const model = arg("model", null);
  if (model && (verify || verifyFirstAll)) { console.error("--model（DAgger）では照合を使えない。--verify 0 にする"); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });
  const todo = plan.shards.filter((s) => !fs.existsSync(s.out));
  console.log(JSON.stringify({ pairs: plan.pairs.length, shards: plan.shards.length, todo: todo.length, jobs }));
  if (process.argv.includes("--dry-run")) { for (const s of todo) console.log(JSON.stringify(s)); process.exit(0); }
  const manifest = path.join(outDir, "manifest.jsonl");
  let next = 0, bad = 0, done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const sh = todo[next++];
      const v = verifyFirstAll && sh.pair === 0 && sh.shard === 0 ? (sh.seedEnd - sh.seedStart + 1) * 4 : verify;
      const r = await runOne(sh, v, level, allowEval, model);
      let sum = null;
      try { sum = JSON.parse(r.stdout.split("\n").pop()); } catch {}
      if (r.code !== 0) bad++;
      done++;
      const row = { at: new Date().toISOString(), ...sh, out: path.basename(sh.out), verify: v, code: r.code, ms: r.ms, summary: sum,
        error: r.code ? r.stderr : undefined };
      fs.appendFileSync(manifest, JSON.stringify(row) + "\n");
      console.log(`${done}/${todo.length} pair ${sh.pair} shard ${sh.shard} code ${r.code} ${Math.round(r.ms / 1000)}s` +
        (sum ? ` games ${sum.games} decisions ${sum.decisions} bytes ${sum.bytes}` : ""));
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, worker));
  console.log(JSON.stringify({ done, bad }));
  process.exit(bad ? 1 : 0);
}
