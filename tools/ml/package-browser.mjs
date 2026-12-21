// リポジトリのルートで node tools/ml/package-browser.mjs <v2b-run1/weights.json>
// 学習時のパス・引数は公開せず、推論に必要な語彙だけを同梱する。
import { createHash } from "node:crypto";
import fs from "node:fs";
import { buildVocab } from "./features.mjs";
import { decodeModel } from "./model.mjs";

const raw = fs.readFileSync(process.argv[2]);
const sourceSha256 = createHash("sha256").update(raw).digest("hex");
if (sourceSha256 !== "c394911f1f8223f668dd5aa0b6721a0c88c774e2f9070a2598df5fdbb5c8166b") {
  throw new Error("WP2-DIAG-2 の版2bと重みが一致しません");
}
const V = buildVocab(".");
const { format, featureVersion, vocabHash, tensors } = JSON.parse(raw);
const weights = { format, featureVersion, vocabHash, tensors };
decodeModel(weights, V);
const vocab = { hash: V.hash, defIndex: [...V.defIndex], nameIndex: [...V.nameIndex], actIndex: [...V.actIndex] };
fs.writeFileSync(new URL("./v2b.json", import.meta.url), JSON.stringify({ sourceSha256, weights, vocab }));
