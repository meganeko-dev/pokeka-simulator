# WP-2 模倣学習（版1）。feed.mjs が流す特徴量のバッチを読み、候補ごとに点数を付けるモデルを学習する。
# 設計: docs/cpu-ml-wp2-training-2026-12-20.md
#   python tools/ml/train.py --train-dir DIR --val-dir DIR --out DIR [--epochs 2] [--workers 8] [--batch 512]
#   python tools/ml/train.py --eval-only --model DIR/model.pt --val-dir DIR   （一致率だけ測る）
import argparse, base64, hashlib, json, math, os, queue, subprocess, sys, threading, time
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as Fn

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAGIC = 0x57503242
N_SLOTS, SLOT_F, GLOBAL_F, CTX_F, CAND_F, CARD_F, BAG_LEN = 18, 32, 40, 26, 44, 32, 228
BAGS = [32, 60, 60, 60, 6, 10]
AGROUPS = ["attack", "attachEnergy", "trainer", "evolve", "retreat", "endTurn", "other"]  # action-groups.mjs と同じ順
DKINDS = ["setupActive", "setupBench", "action", "search", "choosePokemon", "promote:attackKO", "promote:catalogKO",
          "handCost", "chooseCards", "retreatPayment", "benchOverflow", "extraDraw", "lookTop", "chooseOption", "optional", "chooseNumber"]
D_CARD, D_SLOT, D_ACT, D_STATE, D_CAND, D_HEAD = 32, 64, 16, 256, 128, 128


def vocab_info():
    out = subprocess.run(["node", "--input-type=module", "-e", """
const F = await import(process.argv[1] + "/tools/ml/features.mjs");
const V = F.buildVocab(process.argv[1]);
process.stdout.write(JSON.stringify({ nDefs: V.nDefs, nActs: V.nActs, hash: V.hash, version: F.FEATURE_VERSION,
  cardStatic: Buffer.from(V.cardStatic.buffer).toString("base64") }));
""", ROOT], capture_output=True, check=True, text=True)
    v = json.loads(out.stdout)
    v["cardStatic"] = np.frombuffer(base64.b64decode(v["cardStatic"]), dtype=np.float32).reshape(v["nDefs"], CARD_F).copy()
    return v


class Model(nn.Module):
    def __init__(self, n_defs, n_acts, card_static, emb_dropout=0.1):
        super().__init__()
        self.emb_dropout = emb_dropout
        self.E = nn.Embedding(n_defs, D_CARD)
        nn.init.normal_(self.E.weight, std=0.02)
        self.register_buffer("static", torch.tensor(card_static))
        self.Ws = nn.Linear(CARD_F, D_CARD)
        self.A = nn.Embedding(n_acts, D_ACT)
        nn.init.normal_(self.A.weight, std=0.02)
        self.slot1 = nn.Linear(SLOT_F + 2 * D_CARD, D_SLOT)
        self.slot2 = nn.Linear(D_SLOT, D_SLOT)
        d_state_in = 6 * D_SLOT + len(BAGS) * D_CARD + GLOBAL_F + CTX_F + D_CARD + D_ACT
        self.st1 = nn.Linear(d_state_in, D_STATE)
        self.st2 = nn.Linear(D_STATE, D_STATE)
        self.c1 = nn.Linear(CAND_F + D_CARD + D_SLOT, D_CAND)
        self.h1 = nn.Linear(D_STATE + D_CAND, D_HEAD)
        self.h2 = nn.Linear(D_HEAD, 1)

    def card(self, idx):
        e = self.E(idx)
        if self.training and self.emb_dropout > 0:
            e = e * (torch.rand(idx.shape + (1,), device=idx.device) >= self.emb_dropout)
        v = e + self.Ws(self.static[idx])
        return v * (idx > 0).unsqueeze(-1)

    def forward(self, b):
        B = b["slotF"].shape[0]
        sl = torch.cat([b["slotF"], self.card(b["slotIdx"][:, :, 0]), self.card(b["slotIdx"][:, :, 1])], -1)
        h = Fn.relu(self.slot2(Fn.relu(self.slot1(sl))))
        h = h * (b["slotF"][:, :, 0:1] > 0)
        sA, sB, oA, oB = h[:, 0], h[:, 1:9], h[:, 9], h[:, 10:18]
        pool = torch.cat([sA, sB.sum(1), sB.max(1).values, oA, oB.sum(1), oB.max(1).values], -1)
        bags, o = [], 0
        for n in BAGS:
            bags.append(self.card(b["bags"][:, o:o + n]).sum(1) / 10.0); o += n
        act = self.A(b["idx"][:, 1]) * (b["idx"][:, 1:2] > 0)
        x = torch.cat([pool] + bags + [b["globalF"], b["ctxF"], self.card(b["idx"][:, 0]), act], -1)
        s = Fn.relu(self.st2(Fn.relu(self.st1(x))))
        ref = b["candIdx"][:, :, 1]
        hz = torch.cat([torch.zeros(B, 1, D_SLOT, device=h.device), h], 1)
        sref = torch.gather(hz, 1, ref.unsqueeze(-1).expand(-1, -1, D_SLOT))
        c = Fn.relu(self.c1(torch.cat([b["candF"], self.card(b["candIdx"][:, :, 0]), sref], -1)))
        K = c.shape[1]
        z = Fn.relu(self.h1(torch.cat([s.unsqueeze(1).expand(-1, K, -1), c], -1)))
        logits = self.h2(z).squeeze(-1)
        return logits.masked_fill(~b["legal"], float("-inf"))


def read_exact(f, n):
    data = f.read(n)
    if len(data) != n:
        raise EOFError("feed が途中で終わった")
    return data


def read_batch(f):
    head = np.frombuffer(read_exact(f, 12), dtype=np.int32)
    if head[0] != MAGIC:
        raise ValueError("バッチの頭が違う")
    B, K = int(head[1]), int(head[2])
    if B == 0:
        return None
    spec = [("slotF", np.float32, (B, N_SLOTS, SLOT_F)), ("slotIdx", np.int16, (B, N_SLOTS, 2)), ("globalF", np.float32, (B, GLOBAL_F)),
            ("ctxF", np.float32, (B, CTX_F)), ("idx", np.int16, (B, 2)), ("bags", np.int16, (B, BAG_LEN)),
            ("candF", np.float32, (B, K, CAND_F)), ("candIdx", np.int16, (B, K, 2)), ("legal", np.uint8, (B, K)),
            ("label", np.int16, (B,)), ("kind", np.int16, (B,)), ("grp", np.int16, (B,))]
    out = {}
    for name, dt, shape in spec:
        n = int(np.prod(shape)) * np.dtype(dt).itemsize
        out[name] = np.frombuffer(read_exact(f, n), dtype=dt).reshape(shape)
    return out


def to_device(b, dev):
    t = {}
    for k in ("slotF", "globalF", "ctxF", "candF"):
        t[k] = torch.from_numpy(b[k].copy()).to(dev)
    for k in ("slotIdx", "idx", "bags", "candIdx", "label", "kind", "grp"):
        t[k] = torch.from_numpy(b[k].astype(np.int64)).to(dev)
    t["legal"] = torch.from_numpy(b["legal"].astype(bool)).to(dev)
    return t


def shard_list(dirs):
    """シャードの置き場所（カンマ区切りで複数可）の .rec.zst を全部並べる"""
    out = []
    for d in dirs.split(","):
        out += [os.path.join(d, f) for f in os.listdir(d) if f.endswith(".rec.zst")]
    return sorted(out)


def feeds(shards, workers, batch, seed, epochs, shuffle=True, buffer=30000, keep_mod=0):
    """シャードを workers 個の feed.mjs に分け、出てくるバッチを1つの列にまとめる"""
    q = queue.Queue(maxsize=workers * 4)
    groups = [shards[i::workers] for i in range(workers)]
    groups = [g for g in groups if g]
    procs, stats = [], []

    def run(g, i):
        args = ["node", os.path.join(ROOT, "tools/ml/feed.mjs"), "--shards", ",".join(g), "--batch", str(batch),
                "--seed", str(seed * 1000 + i), "--epochs", str(epochs), "--buffer", str(buffer)] + ([] if shuffle else ["--no-shuffle"]) \
            + (["--keep-seed-mod", str(keep_mod)] if keep_mod else [])
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=1 << 20)
        procs.append(p)
        while True:
            b = read_batch(p.stdout)
            if b is None:
                break
            q.put(b)
        p.wait()
        err = p.stderr.read().decode().strip().splitlines()
        if p.returncode != 0:
            q.put(RuntimeError("feed が失敗した: " + "\n".join(err[-5:])))
        else:
            stats.append(json.loads(err[-1]))
        q.put(None)

    ths = [threading.Thread(target=run, args=(g, i), daemon=True) for i, g in enumerate(groups)]
    for t in ths:
        t.start()
    done = 0
    while done < len(ths):
        b = q.get()
        if b is None:
            done += 1
            continue
        if isinstance(b, Exception):
            raise b
        yield b
    feeds.last_stats = stats


@torch.no_grad()
def evaluate(model, shards, dev, workers=4, batch=1024):
    model.eval()
    n = np.zeros(len(DKINDS) + 1); hit = np.zeros(len(DKINDS) + 1); loss_sum = 0.0
    gn = np.zeros(len(AGROUPS)); gh = np.zeros(len(AGROUPS))
    for nb in feeds(shards, workers, batch, 0, 1, shuffle=False):
        b = to_device(nb, dev)
        logits = model(b)
        loss_sum += Fn.cross_entropy(logits, b["label"], reduction="sum").item()
        ok = (logits.argmax(-1) == b["label"]).cpu().numpy()
        kind = nb["kind"].astype(int)
        for k in range(len(DKINDS)):
            m = kind == k
            n[k] += m.sum(); hit[k] += ok[m].sum()
        n[-1] += len(ok); hit[-1] += ok.sum()
        g = nb["grp"].astype(int)
        for k in range(len(AGROUPS)):
            m = g == k
            gn[k] += m.sum(); gh[k] += ok[m].sum()
    model.train()
    res = {"decisions": int(n[-1]), "agreement": float(hit[-1] / max(1, n[-1])), "loss": loss_sum / max(1, n[-1]),
           "byKind": {DKINDS[k]: {"n": int(n[k]), "agreement": float(hit[k] / n[k])} for k in range(len(DKINDS)) if n[k]},
           "byActionGroup": {AGROUPS[k]: {"n": int(gn[k]), "agreement": float(gh[k] / gn[k])} for k in range(len(AGROUPS)) if gn[k]},
           "stats": getattr(feeds, "last_stats", None)}
    return res


def export_weights(model, vocab, path, meta):
    sd = {k: v.detach().cpu().numpy().astype(np.float32) for k, v in model.state_dict().items()}
    obj = {"format": "pokeka-ml-v1", "featureVersion": vocab["version"], "vocabHash": vocab["hash"], "meta": meta,
           "tensors": {k: {"shape": list(a.shape), "data": base64.b64encode(a.tobytes()).decode()} for k, a in sd.items()}}
    with open(path, "w") as f:
        json.dump(obj, f)
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-dir"); ap.add_argument("--val-dir", required=True); ap.add_argument("--out")
    ap.add_argument("--epochs", type=int, default=2); ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--batch", type=int, default=512); ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--seed", type=int, default=1); ap.add_argument("--eval-every", type=int, default=10000)
    ap.add_argument("--max-steps", type=int, default=0); ap.add_argument("--eval-only", action="store_true")
    ap.add_argument("--model")
    ap.add_argument("--dump-logits"); ap.add_argument("--dump-n", type=int, default=2000); ap.add_argument("--dump-shard"); ap.add_argument("--dump-f64", action="store_true")
    ap.add_argument("--export-only", action="store_true")
    ap.add_argument("--keep-seed-mod", type=int, default=0)  # 学習のデータだけ、シード % M == 0 の試合に絞る（WP2-TRAIN-3。確認データには使わない）
    ap.add_argument("--group-weights", default="")  # 例 attachEnergy=3,attack=3,retreat=3。教師の手がその群の番の行動の判断の損失に掛ける（WP2-TRAIN-4）
    ap.add_argument("--est-decisions", type=int, default=32_000_000)  # 学習率の下げ方の長さ（1周の判断の数の見込み）
    a = ap.parse_args()
    torch.manual_seed(a.seed); np.random.seed(a.seed)
    dev = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    vocab = vocab_info()
    model = Model(vocab["nDefs"], vocab["nActs"], vocab["cardStatic"]).to(dev)
    val = shard_list(a.val_dir)
    if a.dump_logits:
        # JS と Python の一致の確認用。1つのシャードの先頭から順に（入れ替えなし）、CPU で点数を出す。
        # --dump-f64: float64 で計算する（2026-12-20 から、一致の確認はこちらと比べる。float32 は点数が大きいと丸めの差が 10^-4 を超えるため）
        model = model.to("cpu"); model.load_state_dict(torch.load(a.model, map_location="cpu")); model.eval()
        if a.dump_f64: model = model.double()
        rows = []
        with torch.no_grad():
            for nb in feeds([a.dump_shard], 1, 256, 0, 1, shuffle=False):
                bt = to_device(nb, "cpu")
                if a.dump_f64:
                    for k in ("slotF", "globalF", "ctxF", "candF"): bt[k] = bt[k].double()
                lg = model(bt).numpy()
                for i in range(lg.shape[0]):
                    if len(rows) >= a.dump_n: break
                    rows.append([None if not np.isfinite(x) else float(x) for x in lg[i]])
                if len(rows) >= a.dump_n: break
        with open(a.dump_logits, "w") as f:
            json.dump(rows, f)
        print(json.dumps({"dumped": len(rows)}))
        return
    if a.export_only:
        model.load_state_dict(torch.load(a.model, map_location=dev))
        os.makedirs(a.out, exist_ok=True)
        print(json.dumps({"weightsSha256": export_weights(model, vocab, os.path.join(a.out, "weights.json"), {"from": a.model})}))
        return
    if a.eval_only:
        model.load_state_dict(torch.load(a.model, map_location=dev))
        print(json.dumps(evaluate(model, val, dev), ensure_ascii=False))
        return
    os.makedirs(a.out, exist_ok=True)
    train = shard_list(a.train_dir)
    log = open(os.path.join(a.out, "train-log.jsonl"), "a")
    def emit(o):
        o["t"] = round(time.time() - t0, 1); line = json.dumps(o, ensure_ascii=False); print(line, flush=True); log.write(line + "\n"); log.flush()
    t0 = time.time()
    n_params = sum(p.numel() for p in model.parameters())
    emit({"event": "start", "device": str(dev), "params": n_params, "train": len(train), "val": len(val), "args": vars(a),
          "vocabHash": vocab["hash"], "torch": torch.__version__})
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4)
    est_steps = a.max_steps or int(a.est_decisions * a.epochs / a.batch)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: max(0.05, 0.5 * (1 + math.cos(math.pi * min(1.0, s / est_steps)))))
    gw = None
    if a.group_weights:
        wv = [1.0] * (len(AGROUPS) + 1)  # 先頭は action 以外（grp = -1）
        for kv in a.group_weights.split(","):
            k, v = kv.split("=")
            if k not in AGROUPS:
                raise SystemExit("知らない群: " + k)
            wv[AGROUPS.index(k) + 1] = float(v)
        gw = torch.tensor(wv, device=dev)
    step, seen, run_loss, run_hit, run_n = 0, 0, 0.0, 0, 0
    for nb in feeds(train, a.workers, a.batch, a.seed, a.epochs, keep_mod=a.keep_seed_mod):
        b = to_device(nb, dev)
        logits = model(b)
        if gw is None:
            loss = Fn.cross_entropy(logits, b["label"])
        else:
            w = gw[(b["grp"] + 1).clamp(min=0)]
            loss = (Fn.cross_entropy(logits, b["label"], reduction="none") * w).sum() / w.sum()
        opt.zero_grad(set_to_none=True); loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step(); sched.step(); step += 1; seen += len(nb["label"])
        run_loss += loss.item() * len(nb["label"]); run_hit += (logits.argmax(-1) == b["label"]).sum().item(); run_n += len(nb["label"])
        if step % 500 == 0:
            emit({"event": "train", "step": step, "seen": seen, "loss": run_loss / run_n, "agreement": run_hit / run_n, "lr": sched.get_last_lr()[0]})
            run_loss, run_hit, run_n = 0.0, 0, 0
        if step % a.eval_every == 0:
            emit({"event": "val", "step": step, **evaluate(model, val, dev)})
            torch.save(model.state_dict(), os.path.join(a.out, "model.pt"))
        if a.max_steps and step >= a.max_steps:
            break
    emit({"event": "trainStats", "stats": getattr(feeds, "last_stats", None), "steps": step, "seen": seen})
    torch.save(model.state_dict(), os.path.join(a.out, "model.pt"))
    final = evaluate(model, val, dev)
    emit({"event": "val", "step": step, "final": True, **final})
    h = export_weights(model, vocab, os.path.join(a.out, "weights.json"), {"steps": step, "seen": seen, "args": vars(a)})
    emit({"event": "exported", "weightsSha256": h})


if __name__ == "__main__":
    main()
