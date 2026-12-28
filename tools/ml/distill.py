# 共通蒸留（モデル拡大 計画v4）。A0 の方策と価値、実際の勝敗から、b0・b・c0 の初めの重みを学ぶ。条件は scale-config.json だけから読む。
#   python tools/ml/distill.py scan  --data DIR --a0 DIR            全部の使う判断を A0 で採点し直せるか（重みは作らない）
#   python tools/ml/distill.py bench --data DIR --a0 DIR --arch b   学習の歩と確認の時間・メモリ（重みは書かない）
#   python tools/ml/distill.py trial --data DIR --a0 DIR --arch b --out DIR --budget FILE              学習率の選択（候補を決めた順に1回ずつ）
#   python tools/ml/distill.py train --data DIR --a0 DIR --arch b --out DIR --budget FILE --series s1 --trial DIR/trial.json
# trial と train は、scale-config.json の approved.distill が真になるまで動かない。
# --data は distill-manifest.json の192ファイルの置き場所、--a0 は A0 の model.pt・weights.json の場所。どちらも始める前にハッシュを照合する。
#
# 1判断が持つ値は、5つに分けて名前を付ける（混ぜない）。損失が受け取るのは後ろの3つだけ:
#   gen（生成した方策の番号）、played・genLogp・genValue（過去の実行手・そのときの確率と価値。監査だけ）、a0Logp、a0Value、outcome
import argparse, hashlib, json, math, os, resource, subprocess, sys, time
import numpy as np, torch, torch.nn.functional as Fn
import train as T

HERE = os.path.dirname(os.path.abspath(__file__)); MANIFEST = os.path.join(HERE, "distill-manifest.json"); CFG = json.load(open(os.path.join(HERE, "scale-config.json")))
D = CFG["distill"]


def sha(f): return hashlib.sha256(open(f, "rb").read()).hexdigest()


def node(code):
    return json.loads(subprocess.run(["node", "--input-type=module", "-e", code], capture_output=True, check=True, text=True, cwd=T.ROOT).stdout)


def losses(lp, v, legal, a0Logp, a0Value, outcome):
    """平均の損失3つと、重みを掛けた合計。過去の実行手は受け取らない。lp・a0Logp は合法でない所が 0"""
    kl = (a0Logp.exp() * legal * (a0Logp - lp)).sum(-1).mean(); av = Fn.mse_loss(v, a0Value); oc = Fn.mse_loss(v, outcome); w = D["loss"]
    return {"policyKl": kl, "a0Value": av, "outcome": oc, "total": w["policyKl"] * kl + w["a0Value"] * av + w["outcome"] * oc}


@torch.no_grad()
def teach(a0, b):
    """A0 の全合法候補の確率の対数と価値。合法な所が有限でない、合法でない所に点がある、確率の合計が1でない、価値が範囲の外、のどれかで止める"""
    lg, v = a0(b, with_value=True); lp = T.masked_logp(lg, b["legal"]); s = (lp.exp() * b["legal"]).sum(-1)
    bad = (~torch.isfinite(lp)).any(-1) | (torch.isfinite(lg) != b["legal"]).any(-1) | ((s - 1).abs() > 1e-4) | ~torch.isfinite(v) | (v.abs() > 1)
    return lp, v, bad


def batches(files, part, seed, shuffle, workers=8, batch=None):
    """記録のバッチ。返す rec は監査用の5つのうち、記録から来る物（A0 の値は teach が付ける）"""
    for nb in T.feeds(files, workers, batch or D["batch"], seed, D["epochs"] if part == "train" else 1, shuffle=shuffle, hold=part, distill=MANIFEST):
        yield nb, {"gen": nb["gen"], "played": nb["label"], "genLogp": nb["oldlp"], "genValue": nb["oldv"], "outcome": nb["val"]}


def check_split(part):
    st = T.feeds.last_stats
    if any(s.get("holdGames" if part == "train" else "otherGames", 0) for s in st): raise SystemExit("学習用と確認用の試合が混ざった")
    return {"decisions": sum(s["emitted"] for s in st), "games": sum(s["games"] for s in st), "droppedGames": sum(s["droppedGames"] for s in st), "excludedGames": sum(s.get("excludedGames", 0) for s in st), "badLabel": sum(s.get("badLabel", 0) for s in st), "single": sum(s["single"] for s in st), "fallback": sum(s["fallback"] for s in st)}


@torch.no_grad()
def validate(m, a0, files, dev, gens, limit=0):
    """確認用の試合（シード mod 20 = 0）の全部で、同じ損失と、A0 の一番の手との一致を測る。系統ごとの内訳も出す"""
    m.eval(); keys = ["policyKl", "a0Value", "outcome", "total"]; tot = dict.fromkeys(keys, 0.0); n = same = 0; by = {}
    for i, (nb, rec) in enumerate(batches(files, "val", 0, False)):
        b = T.to_device(nb, dev); al, av, bad = teach(a0, b)
        if bad.any(): raise SystemExit("A0 が採点できない判断がある")
        lg, v = m(b, with_value=True); lp = T.masked_logp(lg, b["legal"]); k = len(nb["label"]); L = losses(lp, v, b["legal"], al, av, b["val"])
        for q in keys: tot[q] += L[q].item() * k
        n += k; same += int((lg.argmax(-1) == al.masked_fill(~b["legal"], -math.inf).argmax(-1)).sum())
        kl = (al.exp() * b["legal"] * (al - lp)).sum(-1).cpu().numpy()
        for r in np.unique(rec["gen"]): o = by.setdefault(gens[r], [0, 0.0]); h = rec["gen"] == r; o[0] += int(h.sum()); o[1] += float(kl[h].sum())
        if limit and i + 1 >= limit: break
    m.train(); out = {**{q: x / n for q, x in tot.items()}, "decisions": n, "agreeA0": same / n, "klByRun": {r: x / c for r, (c, x) in sorted(by.items())}}
    if not limit:
        out["data"] = check_split("val")
        if out["data"]["decisions"] != D["expected"]["val"]: raise SystemExit(f"確認用の判断の数が、監査した数と違う: {out['data']['decisions']}")
    return out


def fit(arch, lr, steps, series, files, a0, vocab, dev, emit, stop=0):
    """1本を学ぶ。stop: この歩で止める（時間の計測だけ）"""
    s = node(f'const S=await import("./tools/ml/series-seed.mjs");console.log(JSON.stringify([S.trainSeed("{series}",0,"init"),S.trainSeed("{series}",0,"distill")]))')
    torch.manual_seed(s[0]); m = T.new_model(arch, vocab, "cpu", emb_dropout=D["embDropout"]).to(dev); m.train(); torch.manual_seed(s[1])
    opt = torch.optim.AdamW(m.parameters(), lr=lr, weight_decay=D["weightDecay"]); w = D["warmupSteps"]
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda i: (i + 1) / w if i < w else max(D["minLrRatio"], 0.5 * (1 + math.cos(math.pi * min(1.0, (i - w) / max(1, steps - w))))))
    run = dict.fromkeys(["policyKl", "a0Value", "outcome", "total"], 0.0); rn = i = seen = 0; t0 = time.time(); marks = []
    for nb, _ in batches(files, "train", s[1], True):
        b = T.to_device(nb, dev); al, av, bad = teach(a0, b)
        if bad.any(): raise SystemExit("A0 が採点できない判断がある")
        lg, v = m(b, with_value=True); L = losses(T.masked_logp(lg, b["legal"]), v, b["legal"], al, av, b["val"])
        x = {k: q.item() for k, q in L.items()}
        if not all(map(math.isfinite, x.values())): return m, {"finite": False, "steps": i, "seen": seen}
        opt.zero_grad(set_to_none=True); L["total"].backward(); torch.nn.utils.clip_grad_norm_(m.parameters(), 1.0); opt.step(); sched.step(); i += 1; n = len(nb["label"]); seen += n; rn += n
        for k in run: run[k] += x[k] * n
        if i % 50 == 0: marks.append((i, seen, time.time() - t0))
        if i % 500 == 0 or i == 1: emit({"event": "train", "step": i, "seen": seen, "lr": sched.get_last_lr()[0], **{k: q / rn for k, q in run.items()}}); run = dict.fromkeys(run, 0.0); rn = 0
        if i >= (stop or steps) and (stop or steps < D["expected"]["train"] // D["batch"]): break
    else: # 全部のデータを流し切った
        got = check_split("train")
        if got["decisions"] != D["expected"]["train"] * D["epochs"]: raise SystemExit(f"学習用の判断の数が、監査した数と違う: {got['decisions']}")
    return m, {"finite": True, "steps": i, "seen": seen, "marks": marks, "order": getattr(T.feeds, "last_order", None), "params": sum(p.numel() for p in m.parameters())}


def choose_lr(rows):
    """台帳の決め方。最小との差が 1% 以内なら、小さい学習率。有限でない候補は外す。3つとも外れたら止める"""
    ok = [r for r in rows if r["finite"] and math.isfinite(r["total"])]
    if not ok: raise SystemExit("3つの候補がどれも使えない。止めて報告する")
    best = min(r["total"] for r in ok); return min(r["lr"] for r in ok if r["total"] <= best * (1 + D["lrTrial"]["tieRatio"]))


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("mode", choices=["scan", "bench", "trial", "train"])
    for k in ("data", "a0", "arch", "out", "series", "trial", "budget", "budget-reviewed"): ap.add_argument("--" + k)
    ap.add_argument("--steps", type=int, default=300); ap.add_argument("--val-batches", type=int, default=100); ap.add_argument("--part", default="0/1");  # bench の確認の計測は、この数のバッチだけ（0 = 全部。全件は197秒、2026-12-28 実測）
    ap.add_argument("--workers", type=int, default=8); a = ap.parse_args()
    real = a.mode in ("trial", "train")
    if real and not CFG["approved"]["distill"]: raise SystemExit("共通蒸留はまだ承認されていない（scale-config.json の approved.distill）")
    if a.mode != "scan" and a.arch not in ("b0", "b", "c0"): raise SystemExit("--arch は b0・b・c0 のどれか")
    if sha(a.a0 + "/model.pt") != CFG["a0"]["modelPtSha256"] or sha(a.a0 + "/weights.json") != CFG["a0"]["weightsSha256"]: raise SystemExit("A0 の重みが、固定したハッシュと違う")
    man = json.load(open(MANIFEST)); gens = [f["run"] for f in man["files"]]; files = [os.path.join(a.data, f["file"]) for f in man["files"]]
    v = subprocess.run(["node", os.path.join(HERE, "distill-data.mjs"), "verify", "--data", a.data], capture_output=True, text=True)
    if v.returncode: raise SystemExit("蒸留の元のファイルが一覧と合わない: " + v.stdout[-800:] + v.stderr[-800:])
    vocab = T.vocab_info(); dev = torch.device("mps" if torch.backends.mps.is_available() else "cpu"); a0 = T.load_model(a.a0 + "/model.pt", vocab, dev, emb_dropout=0.0).eval(); t0 = time.time()
    if a.mode == "scan":
        p, q = map(int, a.part.split("/")); files = files[p::q]; r = {"part": a.part, "files": len(files), "decisions": 0, "bad": 0, "genBad": 0, "sameAsPlayed": 0, "outcome": {"1": 0, "-1": 0, "0": 0}, "byRun": {}, "minLegalLogp": 0.0}
        for part in ("train", "val"):
            n = 0
            for nb, rec in batches(files, part, 0, False, a.workers, 2048):
                b = T.to_device(nb, dev); lp, vv, bad = teach(a0, b); k = len(nb["label"]); n += k; r["bad"] += int(bad.sum())
                r["genBad"] += int((~np.isfinite(rec["genLogp"]) | (rec["genLogp"] > 0) | ~np.isfinite(rec["genValue"]) | (np.abs(rec["genValue"]) > 1)).sum())
                r["sameAsPlayed"] += int((lp.masked_fill(~b["legal"], -math.inf).argmax(-1) == b["label"]).sum()); r["minLegalLogp"] = min(r["minLegalLogp"], lp.min().item())
                for x in (1, -1, 0): r["outcome"][str(x)] += int((rec["outcome"] == x).sum())
                for g, c in zip(*np.unique(rec["gen"], return_counts=True)): r["byRun"][gens[g]] = r["byRun"].get(gens[g], 0) + int(c)
            r[part] = check_split(part); r["decisions"] += n
            if n != r[part]["decisions"]: raise SystemExit("流した数と数えた数が違う")
        r["seconds"] = round(time.time() - t0); r["ok"] = not r["bad"] and not r["genBad"]; print(json.dumps(r)); raise SystemExit(0 if r["ok"] else 3)
    if a.mode == "bench":
        m, r = fit(a.arch, D["lrTrial"]["candidates"][0], D["expected"]["train"] // D["batch"], "s1", files, a0, vocab, dev, lambda o: None, stop=a.steps + 50); k = r["marks"]; (i0, s0, x0), (i1, s1, x1) = k[0], k[-1]; t1 = time.time()
        val = validate(m, a0, files, dev, gens, a.val_batches); t2 = time.time()
        print(json.dumps({"mode": "bench", "arch": a.arch, "params": r["params"], "steps": i1 - i0, "msPerStep": round(1000 * (x1 - x0) / (i1 - i0), 1), "decisionsPerSec": round((s1 - s0) / (x1 - x0)), "startSec": round(x0 - 50 * (x1 - x0) / (i1 - i0), 1),
                          "stepsPerEpoch": math.ceil(D["expected"]["train"] / D["batch"]), "valSec": round(t2 - t1), "valDecisions": val["decisions"], "mpsDriverGB": round(torch.mps.driver_allocated_memory() / 2**30, 2),
                          "pythonMaxRssGB": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 2**30, 2), "feedMaxRssGB": round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 2**30, 2), "note": "計測だけ。重みは書いていない"})); return
    # ---- ここから本番（承認の後だけ）
    if not (a.out and a.budget): raise SystemExit("--out と --budget が要る")
    if subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True, cwd=T.ROOT).stdout.strip(): raise SystemExit("コミットしていない変更がある。凍結した作業ツリーで回すこと")
    if os.path.exists(a.out): raise SystemExit("出力の場所がもうある。途中からの再開はしない。残っている物を確かめてから、別の場所で始めからやり直す")
    rows = [json.loads(x) for x in open(a.budget)] if os.path.exists(a.budget) else []
    st = node(f'const G=await import("./tools/ml/scale-guard.mjs");console.log(JSON.stringify(G.budgetState({json.dumps(rows)},{1.5 if a.mode == "train" else 1.0},{json.dumps((a.budget_reviewed or "").split(","))})))')
    if st["state"] != "ok": raise SystemExit(f"予算の線で止める: {st}")
    os.makedirs(a.out); log = open(os.path.join(a.out, "train-log.jsonl"), "a"); commit = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, cwd=T.ROOT, check=True).stdout.strip()
    def emit(o): o["t"] = round(time.time() - t0, 1); s = json.dumps(o, ensure_ascii=False); print(s, flush=True); log.write(s + "\n"); log.flush()
    base = {"commit": commit, "config": sha(os.path.join(HERE, "scale-config.json")), "manifest": man["listSha256"], "a0": CFG["a0"]["weightsSha256"], "arch": a.arch}; emit({"event": "start", **base, "args": vars(a), "torch": torch.__version__})
    try:
        if a.mode == "trial":
            t = D["lrTrial"]; out = []
            for lr in t["candidates"]:
                m, r = fit(a.arch, lr, t["steps"], t["series"], files, a0, vocab, dev, emit); val = validate(m, a0, files, dev, gens) if r["finite"] else {"total": None}
                out.append({"lr": lr, "finite": r["finite"], "steps": r["steps"], **val}); emit({"event": "trial", **out[-1]})
            json.dump({**base, "rows": out, "lr": choose_lr(out)}, open(os.path.join(a.out, "trial.json"), "w")); return
        tr = json.load(open(a.trial))
        if any(tr[k] != base[k] for k in ("config", "manifest", "a0", "arch")) or [r["lr"] for r in tr["rows"]] != D["lrTrial"]["candidates"] or tr["lr"] != choose_lr(tr["rows"]): raise SystemExit("学習率の選択の記録が、いまの条件と合わない")
        if a.series not in CFG["series"]: raise SystemExit("--series が正しくない")
        m, r = fit(a.arch, tr["lr"], math.ceil(D["expected"]["train"] / D["batch"]) * D["epochs"], a.series, files, a0, vocab, dev, emit)
        if not r["finite"]: raise SystemExit("損失が有限でない。重みを書かずに止める")
        val = validate(m, a0, files, dev, gens); emit({"event": "val", "final": True, "lr": tr["lr"], **{k: r[k] for k in ("steps", "seen", "order", "params")}, **val})
        torch.save(m.state_dict(), os.path.join(a.out, "model.pt")); emit({"event": "exported", "weightsSha256": T.export_weights(m, vocab, os.path.join(a.out, "weights.json"), {"distill": True, **base, "series": a.series, "lr": tr["lr"], "steps": r["steps"]})})
    finally:
        with open(a.budget, "a") as f: f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "hours": (time.time() - t0) / 3600, "phase": "gate5", "what": f"distill {a.mode} {a.arch} {a.series or ''}"}, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
