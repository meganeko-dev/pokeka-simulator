// 蒸留の元の記録の一覧（distill-manifest.json）を作る・確かめる。学習は、この一覧にあるファイルだけを、ハッシュを確かめてから使う。
//   node tools/ml/distill-data.mjs build  --data DIR     一覧を作る（すでにあれば断る）
//   node tools/ml/distill-data.mjs verify --data DIR     全ファイルの大きさ・SHA-256・頭の条件・重みを確かめる（終了コード 3 = 違う）
// 一覧の1行は1ファイル。番号（並びの順）が、判断1つずつに付ける「生成した方策」の番号になる。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import crypto from "node:crypto";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const MANIFEST = path.join(here, "distill-manifest.json");
export const RUNS = ["b-1", "b-2", "c-1", "c-2", "d005-1", "d005-2", "d010-1", "d010-2"], ITERS = [2, 3, 4], WORKERS = 8;
const PENALTY = { b: 0, c: 0, d005: 0.005, d010: 0.01 };
export function sha256File(f) { return new Promise((res, rej) => { const h = crypto.createHash("sha256"); fs.createReadStream(f).on("data", (b) => h.update(b)).on("end", () => res(h.digest("hex"))).on("error", rej); }); }
/** 頭の1行だけを読む */
export async function readHeader(f) {
  const s = fs.createReadStream(f), z = s.pipe(zlib.createZstdDecompress()); z.on("error", () => {});
  for await (const l of readline.createInterface({ input: z })) { s.destroy(); const r = JSON.parse(l); if (r[0] !== "H") throw new Error("頭の行が無い: " + f); return r[1]; }
  throw new Error("空の記録: " + f);
}
export const planned = () => RUNS.flatMap((run) => ITERS.flatMap((iter) => Array.from({ length: WORKERS }, (_, w) => ({ run, iter, worker: w, file: `${run}/data${String(iter).padStart(3, "0")}/w${w}.rec.zst` }))));
export const listHash = (files) => crypto.createHash("sha256").update(files.map((x) => `${x.file} ${x.bytes} ${x.sha256}`).join("\n")).digest("hex");

/** 1ファイルの頭が、その場所にあるべき記録か（甲・別の回り・別の罰の混入を見つける） */
export function headerProblems(x, h, modelSha) {
  const out = [], want = { iter: x.iter, worker: x.worker, seedScheme: "sequential", workers: WORKERS, games: 2500, runSeed: +x.run.split("-")[1], temp: 1, modelHash: modelSha, seedStart: 800000, seedEnd: 899999 };
  for (const [k, v] of Object.entries(want)) if (h[k] !== v) out.push(`${k}: ${h[k]}（必要 ${v}）`);
  if ((h.penalty || 0) !== PENALTY[x.run.split("-")[0]]) out.push(`penalty: ${h.penalty}`);
  return out;
}
/** 一覧とファイルを照合する。問題の並びを返す（空なら良い） */
export async function verify(data, man, { workers = 8 } = {}) {
  const bad = [], want = planned(), F = man.files;
  if (F.length !== want.length || want.some((x, i) => F[i].file !== x.file)) bad.push("一覧の中身が、決めた192ファイルと違う");
  if (new Set(F.map((x) => x.sha256)).size !== F.length) bad.push("同じ中身のファイルがある");
  if (listHash(F) !== man.listSha256) bad.push("一覧のハッシュが違う");
  for (const run of RUNS) for (const it of ITERS) { const d = path.join(data, run, "data" + String(it).padStart(3, "0")); if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (f.endsWith(".rec.zst") && !F.some((x) => x.file === path.relative(data, path.join(d, f)))) bad.push("一覧に無い記録がある: " + path.join(d, f)); }
  let i = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let x; (x = F[i++]);) {
      const f = path.join(data, x.file);
      if (!fs.existsSync(f)) { bad.push("無い: " + x.file); continue; }
      if (fs.statSync(f).size !== x.bytes) { bad.push("大きさが違う: " + x.file); continue; }
      if ((await sha256File(f)) !== x.sha256) { bad.push("SHA-256 が違う: " + x.file); continue; }
      for (const p of headerProblems(x, await readHeader(f), x.modelSha256)) bad.push(`${x.file} の頭 ${p}`);
    }
  }));
  return bad;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; }, data = path.resolve(arg("data"));
  if (process.argv[2] === "build") {
    if (fs.existsSync(MANIFEST)) throw new Error("一覧はもうある。作り直すなら、理由を台帳に書いてから消す");
    const files = [], msha = new Map();
    for (const x of planned()) {
      const f = path.join(data, x.file), wf = path.join(data, x.run, "m" + String(x.iter).padStart(3, "0"), "weights.json");
      if (!msha.has(wf)) msha.set(wf, await sha256File(wf));
      const h = await readHeader(f), p = headerProblems(x, h, msha.get(wf)), j = JSON.parse(fs.readFileSync(f + ".json", "utf8").trim().split("\n").pop());
      if (p.length) throw new Error(x.file + ": " + p.join("、"));
      files.push({ ...x, bytes: fs.statSync(f).size, sha256: await sha256File(f), games: j.games, decisions: j.decisions, modelSha256: h.modelHash, modelFeatureVersion: JSON.parse(fs.readFileSync(wf, "utf8")).featureVersion, engine: h.engineSourceHash, catalog: h.catalogHash, content: h.contentHash });
    }
    const man = { about: "蒸留の元の記録。乙（b）・C（c）・D（d005・d010）の各2本、回り2〜4。甲は入れない。番号は files の並びの順", createdAt: new Date().toISOString(), games: files.reduce((s, x) => s + x.games, 0), decisions: files.reduce((s, x) => s + x.decisions, 0), listSha256: listHash(files) };
    fs.writeFileSync(MANIFEST, "{\n" + Object.entries(man).map(([k, v]) => ` ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join("\n") + '\n "files": [\n' + files.map((x) => "  " + JSON.stringify(x)).join(",\n") + "\n ]\n}\n");
    console.log(JSON.stringify(man));
  } else {
    const t = Date.now(), man = JSON.parse(fs.readFileSync(MANIFEST, "utf8")), bad = await verify(data, man);
    console.log(JSON.stringify({ files: man.files.length, listSha256: man.listSha256, problems: bad, ok: !bad.length, seconds: Math.round((Date.now() - t) / 1000) })); process.exit(bad.length ? 3 : 0);
  }
}
