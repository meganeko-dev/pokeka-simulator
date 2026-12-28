// リポジトリのルートで node tools/ml/package-browser.mjs <weights.json> <2b|m035|d005-2>
// 学習時のパス・引数は公開せず、推論に必要な語彙だけを同梱する。重みは名前ごとに決めた sha256 と一致するものだけを受け付ける。
import { createHash } from "node:crypto";
import fs from "node:fs";
import { buildVocab } from "./features.mjs";
import { decodeModel } from "./model.mjs";

// 2b: WP2-DIAG-2 の版2b。m035: WP2-PPO-4C で第2段階に合格した重み（ppo-run1/m035）。d005-2: WP2-TRAIN-5 の判定用評価に合格した、いまの基準モデル（wp2-train5/d005-2/m005）。
const SOURCES = {
  "2b": { file: "v2b.json", sha256: "c394911f1f8223f668dd5aa0b6721a0c88c774e2f9070a2598df5fdbb5c8166b" },
  m035: { file: "m035.json", sha256: "69804732d7149f9f639445daf38597e8b59cf4a8bf1819b567d4388a061477da" },
  "d005-2": { file: "d005-2.json", sha256: "b2a7afa1f93af604b67cf73d5c8a556327500c8043f0c03604ae5b5a5df68911" },
};

const [src, name = "2b"] = process.argv.slice(2);
const target = SOURCES[name];
if (!target) throw new Error("知らないモデル名: " + name);
const raw = fs.readFileSync(src);
const sourceSha256 = createHash("sha256").update(raw).digest("hex");
if (sourceSha256 !== target.sha256) throw new Error(`${name} の重みと一致しません（${sourceSha256}）`);
const V = buildVocab(".");
const { format, featureVersion, vocabHash, tensors } = JSON.parse(raw);
const weights = { format, featureVersion, vocabHash, tensors };
decodeModel(weights, V);
const vocab = { hash: V.hash, defIndex: [...V.defIndex], nameIndex: [...V.nameIndex], actIndex: [...V.actIndex] };
fs.writeFileSync(new URL("./" + target.file, import.meta.url), JSON.stringify({ sourceSha256, weights, vocab }));
