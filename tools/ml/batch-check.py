# 学ぶ側（Python）の不変性の検査（モデル拡大 段階0）: 1判断だけで計算した点数・価値が、ほかの局面と一緒のバッチ・候補の空きの長さ・並びを変えても同じか。
#   python tools/ml/batch-check.py --shard x.rec.zst --model a0=model.pt --model c0=model.pt
# float64 で見る（式の漏れを、丸めの差と分けるため）。あわせて float32 と float64 の、1判断ごとの差の最大も出す
import argparse, copy, json, os
import numpy as np, torch
import train as T

ap = argparse.ArgumentParser(); ap.add_argument("--shard", required=True); ap.add_argument("--model", action="append", required=True); ap.add_argument("--n", type=int, default=256)
a = ap.parse_args(); voc = T.vocab_info()
M = {k: T.load_model(p, voc, "cpu").eval() for k, p in (x.split("=") for x in a.model)}
nb = next(iter(T.feeds([a.shard], 1, a.n, 7, 1)))
dbl = lambda b: {k: (v.double() if v.is_floating_point() else v) for k, v in b.items()}
b32 = T.to_device(nb, "cpu"); b = dbl(b32); n = len(nb["label"]); K = b["legal"].shape[1]
CAND = ("candF", "candIdx", "legal", "candX")
def take(b, ix): return {k: v[ix] for k, v in b.items()}
def pad(b, m): return {k: (torch.cat([v, torch.zeros((v.shape[0], m) + v.shape[2:], dtype=v.dtype)], 1) if k in CAND else v) for k, v in b.items()}
def noise(b):  # 合法でない候補（空きを含む）の中身を乱しても変わらない
    r = dict(b); q = ~b["legal"]; r["candF"] = b["candF"].clone(); r["candF"][q] = 9.0; r["candX"] = b["candX"].clone(); r["candX"][q] = -7.0; return r
out = {}
with torch.no_grad():
    for k, m32 in M.items():
        m = copy.deepcopy(m32).double(); L, v = m(b, with_value=True); leg = b["legal"]; d = lambda x, y: (x - y).abs().max().item()
        perm = torch.randperm(n); r = {}
        l2, v2 = m(take(b, perm), with_value=True); r["order"] = max(d(l2[leg[perm]], L[perm][leg[perm]]), d(v2, v[perm]))
        l2, v2 = m(pad(b, 17), with_value=True); r["padding"] = max(d(l2[:, :K][leg], L[leg]), d(v2, v)); assert torch.isinf(l2[:, K:]).all()
        l2, v2 = m(noise(b), with_value=True); r["illegalContent"] = max(d(l2[leg], L[leg]), d(v2, v))
        s = 0.0
        for i in range(min(n, 64)):
            c = int(torch.nonzero(leg[i]).max()) + 1; o = take(b, slice(i, i + 1)); o = {q: (x[:, :c] if q in CAND else x) for q, x in o.items()}
            l1, v1 = m(o, with_value=True); s = max(s, d(l1[0][leg[i, :c]], L[i, :c][leg[i, :c]]), d(v1[0], v[i]))
        r["alone"] = s
        l3, v3 = m32(b32, with_value=True); r["f32Score"] = d(l3[leg].double(), L[leg]); r["f32Logp"] = d(T.masked_logp(l3, leg).double(), T.masked_logp(L, leg)); r["f32Value"] = d(v3.double(), v)
        assert torch.isinf(L[~leg]).all()
        r["ok"] = max(r["order"], r["padding"], r["illegalContent"], r["alone"]) <= 1e-9; out[k] = r
print(json.dumps({"decisions": n, "models": out, "ok": all(r["ok"] for r in out.values())}), flush=True); os._exit(0 if all(r["ok"] for r in out.values()) else 1)
