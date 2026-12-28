# 速度の関門（モデル拡大 段階0）: 学習の1歩の時間。実際の供給（feed 8つ、順番どおり）と GPU の計算で、PPO と蒸留の更新を数百回する。
#   python tools/ml/step-bench.py --mode ppo --arch c0 --a0 model.pt --ref v2b-v2/model.pt --train-dir data004 --steps 300 [--out DIR]
# 重みは学習していない乱数から始め、強さの評価には使わない。--out は、数百回だけ動かした重みを JS と Python の一致の確認に使うためだけに書く。
import argparse, json, os, time
import numpy as np, torch, torch.nn.functional as Fn
import train as T

ap = argparse.ArgumentParser()
for k in ("mode", "arch", "a0", "ref", "train-dir", "out"): ap.add_argument("--" + k)
ap.add_argument("--steps", type=int, default=300); ap.add_argument("--batch", type=int, default=1024); ap.add_argument("--lr", type=float, default=1e-4)
a = ap.parse_args(); voc = T.vocab_info(); dev = torch.device("mps"); torch.manual_seed(1)
m = T.load_model(a.a0, voc, dev, emb_dropout=0.0) if a.arch == "a1" else T.new_model(a.arch, voc, dev, emb_dropout=0.0 if a.mode == "ppo" else 0.1)
t = T.load_model(a.a0 if a.mode == "distill" else a.ref, voc, dev).eval()
opt = torch.optim.AdamW(m.parameters(), lr=a.lr, weight_decay=1e-4); w = []; gpu = 0.0; seen = 0; t0 = None
for i, nb in enumerate(T.feeds(T.shard_list(a.train_dir), 8, a.batch, 1, 3)):
    if i == 50: t0 = time.time(); seen = 0; gpu = 0.0
    s = time.time(); b = T.to_device(nb, dev); L, v = m(b, with_value=True); lp = T.masked_logp(L, b["legal"])
    with torch.no_grad(): tl, tv = t(b, with_value=True) if a.mode == "distill" else (t(b), None); tp = T.masked_logp(tl, b["legal"])
    if a.mode == "distill": loss = (tp.exp() * b["legal"] * (tp - lp)).sum(-1).mean() + 0.25 * Fn.mse_loss(v, tv) + 0.25 * Fn.mse_loss(v, b["val"])
    else:
        x = lp.gather(1, b["label"].unsqueeze(1)).squeeze(1); ad = (b["adv"] - b["adv"].mean()) / (b["adv"].std() + 1e-8); r = torch.exp((x - x.detach())); p = lp.exp() * b["legal"]
        loss = -torch.min(r * ad, r.clamp(0.8, 1.2) * ad).mean() + 0.5 * Fn.mse_loss(v, b["ret"]) + 0.01 * (p * lp).sum(-1).mean() + 0.02 * (p * (lp - tp)).sum(-1).mean()
    opt.zero_grad(set_to_none=True); loss.backward(); torch.nn.utils.clip_grad_norm_(m.parameters(), 1.0); opt.step(); loss.item(); gpu += time.time() - s; seen += len(nb["label"])
    if i + 1 >= a.steps + 50: break
el = time.time() - t0
if a.out: os.makedirs(a.out, exist_ok=True); torch.save(m.state_dict(), a.out + "/model.pt"); T.export_weights(m, voc, a.out + "/weights.json", {"speedTestOnly": True})
print(json.dumps({"mode": a.mode, "arch": a.arch, "batch": a.batch, "steps": a.steps, "msPerStep": round(1000 * el / a.steps, 1), "gpuMsPerStep": round(1000 * gpu / a.steps, 1), "decisionsPerSec": round(seen / el), "mpsGB": round(torch.mps.driver_allocated_memory() / 2**30, 2)}), flush=True); os._exit(0)
