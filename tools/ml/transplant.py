# 版1の重みを、追加の特徴量（版2、features2.mjs）の構造へ移す（WP2-TRAIN-5）。
#   python tools/ml/transplant.py --model m035/model.pt --out DIR   → DIR/model.pt と DIR/weights.json
# 追加の数は st1 と c1 の入力の末尾に付くので、今ある重みは位置もそのまま写し、足した列だけを0にする。ほかの層と価値の頭は変えない。
import argparse, json, os
import torch
import train as T

ap = argparse.ArgumentParser(); ap.add_argument("--model", required=True); ap.add_argument("--out", required=True)
a = ap.parse_args()
vocab = T.vocab_info()
sd = torch.load(a.model, map_location="cpu")
if T.is_v2(sd):
    raise SystemExit("もう版2の重み")
new = {k: v.clone() for k, v in sd.items()}
for k, n in (("st1.weight", T.GLOBAL2_F), ("c1.weight", T.CAND2_F)):
    new[k] = torch.cat([sd[k], torch.zeros(sd[k].shape[0], n, dtype=sd[k].dtype)], 1)
os.makedirs(a.out, exist_ok=True)
torch.save(new, os.path.join(a.out, "model.pt"))
m = T.load_model(os.path.join(a.out, "model.pt"), vocab, "cpu")
assert m.extra and all(torch.equal(new[k], v) for k, v in m.state_dict().items())
print(json.dumps({"weightsSha256": T.export_weights(m, vocab, os.path.join(a.out, "weights.json"), {"transplantedFrom": a.model})}))
