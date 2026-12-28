# 共通蒸留（モデル拡大 計画v4）。A0 の方策と価値、実際の勝敗から、b0・b・c0 の初めの重みを学ぶ。条件は scale-config.json だけから読む。
#   python tools/ml/distill.py scan  --data DIR --a0 DIR            全部の使う判断を A0 で採点し直せるか（重みは作らない）
#   python tools/ml/distill.py bench --data DIR --a0 DIR --arch b   学習の歩と確認の時間・メモリ（重みは書かない）
#   python tools/ml/distill.py trial --data DIR --a0 DIR --arch b                          学習率の選択（候補を決めた順に1回ずつ）
#   python tools/ml/distill.py train --data DIR --a0 DIR --arch b --series s1 --ref v2b/model.pt
# trial と train の出力は、scale-config.json の runRoot の trial-構造・distill-構造-系列 だけ。時間は予算台帳（scale-budget.mjs）に付く。
# 学習率の選択は構造ごとに1回だけ。その trial.json のハッシュを予算台帳に残し、2系列とも同じ物を使う。コミット・設定・データの一覧・除外の一覧のどれかが選択のときと違えば、本学習を始めない。
# 途中からの再開は無い。止まったら、残った物を「.failed-番号」へよけて始めからやり直す（同じ構造で2回止まったら、原因調査を記録するまで始めない）。
# trial と train は、scale-config.json の approved.distill が真になるまで動かない。
# --data は distill-manifest.json の192ファイルの置き場所、--a0 は A0 の model.pt・weights.json の場所。どちらも始める前にハッシュを照合する。
#
# 1判断が持つ値は、5つに分けて名前を付ける（混ぜない）。損失が受け取るのは後ろの3つだけ:
#   gen（生成した方策の番号）、played・genLogp・genValue（過去の実行手・そのときの確率と価値。監査だけ）、a0Logp、a0Value、outcome
import argparse, hashlib, json, math, os, resource, signal, subprocess, sys, time
import numpy as np, torch, torch.nn.functional as Fn
import train as T

HERE = os.path.dirname(os.path.abspath(__file__)); MANIFEST = os.path.join(HERE, "distill-manifest.json"); EXCLUDE = os.path.join(HERE, "distill-exclude.json"); CFG = json.load(open(T.SCALE_CONFIG))
D = CFG["distill"]


def sha(f): return hashlib.sha256(open(f, "rb").read()).hexdigest()


def guard(code):
    """scale-guard.mjs の決まりを通す。断られたら、その理由で止まる"""
    r = subprocess.run(["node", "--input-type=module", "-e", f'try {{ const G=await import("./tools/ml/scale-guard.mjs"), B=await import("./tools/ml/scale-budget.mjs"); console.log(JSON.stringify({code} ?? null)); }} catch (e) {{ console.error(e.message); process.exit(9); }}'], capture_output=True, text=True, cwd=T.ROOT)
    if r.returncode: raise SystemExit(r.stderr.strip()[-600:])
    return json.loads(r.stdout)


class Budget:
    """予算台帳に作業を1つ開く。見張りは別の処理で、こちらが強制終了されても時間を付ける。上限に来たら、こちらを止める"""
    def __init__(self, job):
        self.p = subprocess.Popen(["node", os.path.join(HERE, "scale-budget.mjs"), "hold", "--job", json.dumps(job), "--parent", str(os.getpid())], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd=T.ROOT, start_new_session=True)
        a = json.loads(self.p.stdout.readline() or '{"ok": false, "why": "見張りが始まらない"}')
        if not a["ok"]: raise SystemExit(a["why"])
        self.id = a["id"]

    def done(self, **more):
        self.p.stdin.write(json.dumps({"ok": True, **more}) + "\n"); self.p.stdin.close()
        if self.p.wait(): raise SystemExit("予算台帳へ書けなかった")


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
    if any(s.get("excludeSha256") != D["excludeSha256"] for s in st): raise SystemExit("除外の一覧が、固定したハッシュと違う")
    n = sum(s.get("excludedGames", 0) for s in st); want = D["expected"]["excludedTrain" if part == "train" else "excludedVal"]
    if n != want * (D["epochs"] if part == "train" else 1): raise SystemExit(f"除外した試合の数が違う: {n}（必要 {want}）")
    return {"decisions": sum(s["emitted"] for s in st), "games": sum(s["games"] for s in st), "droppedGames": sum(s["droppedGames"] for s in st), "excludedGames": sum(s.get("excludedGames", 0) for s in st), "badLabel": sum(s.get("badLabel", 0) for s in st), "single": sum(s["single"] for s in st), "fallback": sum(s["fallback"] for s in st)}


@torch.no_grad()
def validate(m, a0, files, dev, gens, limit=0, ref=None):
    """確認用の試合（シード mod 20 = 0）の全部で、同じ損失と、A0 の一番の手との一致を測る。系統ごとの内訳も出す"""
    m.eval(); keys = ["policyKl", "a0Value", "outcome", "total"]; tot = dict.fromkeys(keys, 0.0); n = same = 0; by = {}; kr = 0.0
    for i, (nb, rec) in enumerate(batches(files, "val", 0, False)):
        b = T.to_device(nb, dev); al, av, bad = teach(a0, b)
        if bad.any(): raise SystemExit("A0 が採点できない判断がある")
        lg, v = m(b, with_value=True); lp = T.masked_logp(lg, b["legal"]); k = len(nb["label"]); L = losses(lp, v, b["legal"], al, av, b["val"])
        for q in keys: tot[q] += L[q].item() * k
        n += k; same += int((lg.argmax(-1) == al.masked_fill(~b["legal"], -math.inf).argmax(-1)).sum())
        kl = (al.exp() * b["legal"] * (al - lp)).sum(-1).cpu().numpy()
        if ref is not None: kr += float(((lp.exp() * b["legal"]) * (lp - T.masked_logp(ref(b), b["legal"]))).sum())
        for r in np.unique(rec["gen"]): o = by.setdefault(gens[r], [0, 0.0]); h = rec["gen"] == r; o[0] += int(h.sum()); o[1] += float(kl[h].sum())
        if limit and i + 1 >= limit: break
    m.train()
    if limit and i + 1 < limit: raise SystemExit("確認用のデータが足りない")
    out = {**{q: x / n for q, x in tot.items()}, "decisions": n, "agreeA0": same / n, "klByRun": {r: x / c for r, (c, x) in sorted(by.items())}, **({"klRef": kr / n} if ref is not None else {})}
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
    for k in ("data", "a0", "arch", "series", "ref"): ap.add_argument("--" + k)
    ap.add_argument("--steps", type=int, default=300); ap.add_argument("--val-batches", type=int, default=100); ap.add_argument("--part", default="0/1");  # bench の確認の計測は、この数のバッチだけ（0 = 全部。全件は197秒、2026-12-28 実測）
    ap.add_argument("--workers", type=int, default=8); a = ap.parse_args()
    real = a.mode in ("trial", "train")
    if real: guard('G.assertApproved("distill")')
    if a.mode != "scan" and a.arch not in ("b0", "b", "c0"): raise SystemExit("--arch は b0・b・c0 のどれか")
    if sha(a.a0 + "/model.pt") != CFG["a0"]["modelPtSha256"] or sha(a.a0 + "/weights.json") != CFG["a0"]["weightsSha256"]: raise SystemExit("A0 の重みが、固定したハッシュと違う")
    man = json.load(open(MANIFEST)); gens = [f["run"] for f in man["files"]]; files = [os.path.join(a.data, f["file"]) for f in man["files"]]
    v = subprocess.run(["node", os.path.join(HERE, "distill-data.mjs"), "verify", "--data", a.data], capture_output=True, text=True)
    if v.returncode: raise SystemExit("蒸留の元のファイルが一覧と合わない: " + v.stdout[-800:] + v.stderr[-800:])
    if man["listSha256"] != D["manifestListSha256"] or sha(EXCLUDE) != D["excludeSha256"]: raise SystemExit("蒸留の元の一覧か除外の一覧が、scale-config.json で固定したハッシュと違う")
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
    if a.mode == "train" and a.series not in CFG["series"]: raise SystemExit("--series が正しくない")
    test = CFG.get("test") is True; VB = D.get("testValBatches", 0) if test else 0; steps_t = D["lrTrial"]["steps"]; steps_f = D["testTrainSteps"] if test else math.ceil(D["expected"]["train"] / D["batch"]) * D["epochs"]
    if not test and subprocess.run(["git", "status", "--porcelain", "--untracked-files=no"], capture_output=True, text=True, cwd=T.ROOT).stdout.strip(): raise SystemExit("コミットしていない変更がある。凍結した作業ツリーで回すこと")
    commit = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True, cwd=T.ROOT, check=True).stdout.strip(); rows = guard("B.readLedger(B.ledgerPath())")
    base = {"commit": commit, "config": sha(T.SCALE_CONFIG), "manifest": man["listSha256"], "exclude": sha(EXCLUDE), "a0": CFG["a0"]["weightsSha256"], "arch": a.arch, "ledger": rows[0]["id"]}
    root = os.path.expanduser(CFG["runRoot"]); tdir = os.path.join(root, "trial-" + a.arch); out = tdir if a.mode == "trial" else os.path.join(root, f"distill-{a.arch}-{a.series}"); ref = None
    if a.mode == "train":
        lr, trial_sha = load_trial(os.path.join(tdir, "trial.json"), rows, base, steps_t)
        if not a.ref or sha(a.ref) != CFG["ref"]["modelPtSha256"]: raise SystemExit("--ref（版2b の model.pt）が、固定したハッシュと違う")
        ref = T.load_model(a.ref, vocab, dev, emb_dropout=0.0).eval(); base["trial"] = trial_sha
    if os.path.exists(os.path.join(out, "done.json")): raise SystemExit("この作業は、もう終わっている: " + out)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit("止められた（予算の上限か、外からの停止）"))
    book = Budget({"task": "trial" if a.mode == "trial" else "distill", "cond": a.arch, **({"series": a.series} if a.mode == "train" else {})})
    if os.path.exists(out): k = 1 + sum(x.startswith(os.path.basename(out) + ".failed-") for x in os.listdir(root)); os.rename(out, f"{out}.failed-{k}")
    os.makedirs(out); log = open(os.path.join(out, "train-log.jsonl"), "a")
    def emit(o): o["t"] = round(time.time() - t0, 1); s = json.dumps(o, ensure_ascii=False); print(s, flush=True); log.write(s + "\n"); log.flush()
    emit({"event": "start", **base, "job": book.id, "args": vars(a), "torch": torch.__version__})
    if a.mode == "trial":
        t = D["lrTrial"]; got = []
        for lr in t["candidates"]:
            m, r = fit(a.arch, lr, steps_t, t["series"], files, a0, vocab, dev, emit); val = validate(m, a0, files, dev, gens, VB) if r["finite"] else {"total": None, "decisions": 0}
            got.append({"lr": lr, "finite": r["finite"], "steps": r["steps"], "trainDecisions": r["seen"], **val}); emit({"event": "trial", **got[-1]})
        check_trial(got, steps_t); f = os.path.join(out, "trial.json")
        with open(f + ".part", "w") as o: json.dump({**base, "steps": steps_t, "valDecisions": D["expected"]["val"], "series": t["series"], "rows": got, "lr": choose_lr(got)}, o); o.flush(); os.fsync(o.fileno())
        os.replace(f + ".part", f); book.done(trialSha256=sha(f), lr=choose_lr(got)); return
    m, r = fit(a.arch, lr, steps_f, a.series, files, a0, vocab, dev, emit)
    if not r["finite"]: raise SystemExit("損失が有限でない。重みを書かずに止める")
    if r["steps"] != steps_f: raise SystemExit(f"歩数が違う: {r['steps']}（必要 {steps_f}）")
    val = validate(m, a0, files, dev, gens, VB, ref)
    if val["decisions"] != D["expected"]["val"] or not math.isfinite(val["klRef"]): raise SystemExit("確認用の結果がそろわない。重みを書かずに止める")
    emit({"event": "val", "final": True, "lr": lr, **{k: r[k] for k in ("steps", "seen", "order", "params")}, **val}); meta = {"distill": True, **base, "series": a.series, "lr": lr, "steps": r["steps"]}
    torch.save(m.state_dict(), os.path.join(out, "model.pt")); h = T.export_weights(m, vocab, os.path.join(out, "weights.json"), meta); emit({"event": "exported", "weightsSha256": h})
    T.write_done(out, {"kind": "distill", **meta, "valTotal": val["total"], "klRef": val["klRef"], "valDecisions": val["decisions"]}); book.done(weightsSha256=h, trialSha256=trial_sha)


def check_trial(rows, steps):
    """3つの候補が、決めた順に、決めた歩数・決めた確認用の判断の数で終わったか。有限でなくなった候補だけは、途中の歩数でよい"""
    if [r["lr"] for r in rows] != D["lrTrial"]["candidates"]: raise SystemExit("学習率の候補が、決めた物と違う")
    for r in rows:
        if r["finite"] and (r["steps"] != steps or r["decisions"] != D["expected"]["val"]): raise SystemExit(f"学習率 {r['lr']} の試行が、決めた量で終わっていない（{r['steps']}歩、確認 {r['decisions']}判断）")


def load_trial(f, rows, base, steps):
    """構造ごとに1つの、学習率の選択の記録を読む。台帳に残したハッシュと同じ物だけを使い、いまの条件と1つでも違えば止める。返り値は（学習率、ハッシュ）"""
    ok = [r for r in rows if r["ev"] == "end" and r["ok"] and r["task"] == "trial" and r["cond"] == base["arch"]]
    if len(ok) != 1 or not os.path.exists(f): raise SystemExit(f"{base['arch']} の学習率の選択が、終わっていないか、1つに決まらない")
    h = sha(f)
    if h != ok[0]["trialSha256"]: raise SystemExit("trial.json が、予算台帳に残したハッシュと違う")
    tr = json.load(open(f)); diff = [k for k in base if tr.get(k) != base[k]]
    if diff or tr["steps"] != steps or tr["valDecisions"] != D["expected"]["val"]: raise SystemExit(f"学習率の選択のときと、条件が違う: {'、'.join(diff) or '歩数・確認の数'}")
    check_trial(tr["rows"], steps)
    if tr["lr"] != choose_lr(tr["rows"]): raise SystemExit("選んだ学習率が、決め方と合わない")
    return tr["lr"], h


if __name__ == "__main__":
    main()
