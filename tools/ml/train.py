# WP-2 模倣学習（版1）。feed.mjs が流す特徴量のバッチを読み、候補ごとに点数を付けるモデルを学習する。
# 設計: docs/cpu-ml-wp2-training-2026-12-20.md
#   python tools/ml/train.py --train-dir DIR --val-dir DIR --out DIR [--epochs 2] [--workers 8] [--batch 512]
#   python tools/ml/train.py --eval-only --model DIR/model.pt --val-dir DIR   （一致率だけ測る）
# 案4 段4A（docs/cpu-ml-wp2-value-ppo-design-2026-12-21.md 第2節）: --value-head で価値の頭（盤面 256 → 128 → 1、tanh）を足し、
#   方策の損失 + --value-weight × 価値の平均二乗誤差 で学ぶ。--init で既存の重み（例 版2b）から始める（価値の頭は新しく作る）。
# 案4 段4B（同 第3節）: --ppo で、ppo-collect.mjs の記録から PPO の1回りを学ぶ。
#   python tools/ml/train.py --ppo --model cur/model.pt --ref v2b/model.pt --train-dir iterN --val-dir DIR --out iterN+1 \
#     [--epochs 3] [--batch 1024] [--lr 1e-4] [--clip 0.2] [--vf-coef 0.5] [--ent-coef 0.01] [--kl-coef 0.1] [--gae-lambda 0.95]
#   損失 = PPO のクリップ（利得はバッチの中で標準化）+ vf × (価値 − ret)^2 − ent × エントロピー + kl × KL(今の方策 ‖ 版2b の方策)。
#   KL は合法な候補の全部で正確に出す。--val-dir の一致率（教師との）も最後に測る（方策が教師から離れた量の目安）。
import argparse, base64, hashlib, json, math, os, queue, subprocess, sys, threading, time
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as Fn
import c0 as C0M

SCALE_CONFIG = os.environ.get("POKEKA_SCALE_CONFIG") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "scale-config.json")  # 別の設定は試験だけ（中身の決まりは scale-guard.mjs が見る）
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
MAGIC = 0x57503242
N_SLOTS, SLOT_F, GLOBAL_F, CTX_F, CAND_F, CARD_F, BAG_LEN = 18, 32, 40, 26, 44, 32, 228
GLOBAL2_F, CAND2_F = 40, 30  # 版2の追加の数（features2.mjs）。入力の末尾に付く
BAGS = [32, 60, 60, 60, 6, 10]
AGROUPS = ["attack", "attachEnergy", "trainer", "evolve", "retreat", "endTurn", "other"]  # action-groups.mjs と同じ順
DKINDS = ["setupActive", "setupBench", "action", "search", "choosePokemon", "promote:attackKO", "promote:catalogKO",
          "handCost", "chooseCards", "retreatPayment", "benchOverflow", "extraDraw", "lookTop", "chooseOption", "optional", "chooseNumber"]
D_CARD, D_ACT = 32, 16
# 層の幅。a0 は今までの全部のモデル（A0・A1・B0）、b はモデル拡大の比較条件 B（同じ形で幅だけ広い、約70万）
WIDTHS = {"a0": dict(slot=64, state=256, cand=128, head=128, value=128), "b": dict(slot=96, state=352, cand=192, head=192, value=176)}
D_SLOT = 64
SIZES = {"CARD_F": CARD_F, "GLOBAL_F": GLOBAL_F, "GLOBAL2_F": GLOBAL2_F, "CTX_F": CTX_F, "SLOT_F": SLOT_F, "CAND_F": CAND_F, "CAND2_F": CAND2_F,
         "BAGS": [("selfHand", 32), ("selfTrash", 60), ("oppTrash", 60), ("selfDeck", 60), ("selfPrizes", 6), ("oppKnownHand", 10)]}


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
    def __init__(self, n_defs, n_acts, card_static, emb_dropout=0.1, value_head=False, extra=False, widths=None):
        super().__init__()
        self.widths = w = dict(widths or WIDTHS["a0"])
        D_SLOT, D_STATE, D_CAND, D_HEAD, D_VALUE = w["slot"], w["state"], w["cand"], w["head"], w["value"]
        self.extra = extra
        self.value_head = value_head
        self.emb_dropout = emb_dropout
        self.E = nn.Embedding(n_defs, D_CARD)
        nn.init.normal_(self.E.weight, std=0.02)
        self.register_buffer("static", torch.tensor(card_static))
        self.Ws = nn.Linear(CARD_F, D_CARD)
        self.A = nn.Embedding(n_acts, D_ACT)
        nn.init.normal_(self.A.weight, std=0.02)
        self.slot1 = nn.Linear(SLOT_F + 2 * D_CARD, D_SLOT)
        self.slot2 = nn.Linear(D_SLOT, D_SLOT)
        d_state_in = 6 * D_SLOT + len(BAGS) * D_CARD + GLOBAL_F + CTX_F + D_CARD + D_ACT + (GLOBAL2_F if extra else 0)
        self.st1 = nn.Linear(d_state_in, D_STATE)
        self.st2 = nn.Linear(D_STATE, D_STATE)
        self.c1 = nn.Linear(CAND_F + D_CARD + D_SLOT + (CAND2_F if extra else 0), D_CAND)
        self.h1 = nn.Linear(D_STATE + D_CAND, D_HEAD)
        self.h2 = nn.Linear(D_HEAD, 1)
        if value_head:
            self.v1 = nn.Linear(D_STATE, D_VALUE)
            self.v2 = nn.Linear(D_VALUE, 1)

    def card(self, idx):
        e = self.E(idx)
        if self.training and self.emb_dropout > 0:
            e = e * (torch.rand(idx.shape + (1,), device=idx.device) >= self.emb_dropout)
        v = e + self.Ws(self.static[idx])
        return v * (idx > 0).unsqueeze(-1)

    def forward(self, b, with_value=False, trace=None):
        note = (lambda k, v: trace.append((k, v))) if trace is not None else (lambda k, v: None)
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
        x = torch.cat([pool] + bags + [b["globalF"], b["ctxF"], self.card(b["idx"][:, 0]), act] + ([b["globalX"]] if self.extra else []), -1)
        s1 = Fn.relu(self.st1(x)); s = Fn.relu(self.st2(s1))
        note("slot", h); note("stIn", x[:, None]); note("st1", s1[:, None]); note("st2", s[:, None])
        ref = b["candIdx"][:, :, 1]
        hz = torch.cat([torch.zeros(B, 1, h.shape[-1], device=h.device, dtype=h.dtype), h], 1)
        sref = torch.gather(hz, 1, ref.unsqueeze(-1).expand(-1, -1, h.shape[-1]))
        c = Fn.relu(self.c1(torch.cat([b["candF"], self.card(b["candIdx"][:, :, 0]), sref] + ([b["candX"]] if self.extra else []), -1)))
        K = c.shape[1]
        z = Fn.relu(self.h1(torch.cat([s.unsqueeze(1).expand(-1, K, -1), c], -1)))
        note("cand", c); note("head", z)
        logits = self.h2(z).squeeze(-1).masked_fill(~b["legal"], float("-inf"))
        if not with_value:
            return logits
        return logits, torch.tanh(self.v2(Fn.relu(self.v1(s))).squeeze(-1))


def read_exact(f, n):
    data = f.read(n)
    if len(data) != n:
        raise EOFError("feed が途中で終わった")
    return data


def read_batch(f, extra=False, check=False, distill=False):
    head = np.frombuffer(read_exact(f, 12), dtype=np.int32)
    if head[0] != MAGIC:
        raise ValueError("バッチの頭が違う")
    B, K = int(head[1]), int(head[2])
    if B == 0:
        return None
    spec = [("slotF", np.float32, (B, N_SLOTS, SLOT_F)), ("slotIdx", np.int16, (B, N_SLOTS, 2)), ("globalF", np.float32, (B, GLOBAL_F)),
            ("ctxF", np.float32, (B, CTX_F)), ("idx", np.int16, (B, 2)), ("bags", np.int16, (B, BAG_LEN)),
            ("candF", np.float32, (B, K, CAND_F)), ("candIdx", np.int16, (B, K, 2))] + ([("globalX", np.float32, (B, GLOBAL2_F)), ("candX", np.float32, (B, K, CAND2_F))] if extra else []) + [("legal", np.uint8, (B, K)),
            ("label", np.int16, (B,)), ("kind", np.int16, (B,)), ("grp", np.int16, (B,)), ("val", np.float32, (B,)), ("prog", np.float32, (B,)),
            ("oldlp", np.float32, (B,)), ("adv", np.float32, (B,)), ("ret", np.float32, (B,))] + ([("dist", np.float32, (B, K)), ("oldv", np.float32, (B,))] if check else []) \
        + ([("gen", np.int16, (B,)), ("oldv", np.float32, (B,))] if distill else [])
    out = {}
    for name, dt, shape in spec:
        n = int(np.prod(shape)) * np.dtype(dt).itemsize
        out[name] = np.frombuffer(read_exact(f, n), dtype=dt).reshape(shape)
    return out


def to_device(b, dev):
    t = {}
    for k in ("slotF", "globalF", "ctxF", "candF", "val", "oldlp", "adv", "ret") + (("globalX", "candX") if "globalX" in b else ()):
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


def feeds(shards, workers, batch, seed, epochs, shuffle=True, buffer=30000, keep_mod=0, gae_lambda=0.95, check=False, hold=None, distill=None, stall=600):
    """シャードを workers 個の feed.mjs に分け、処理の番号の順に1つずつバッチを取る（届いた順にすると、同じ種でも順番が変わる）
    hold: 蒸留の確認用の分け方（"train" か "val"。シード mod 20）。distill: 蒸留の一覧のファイル。stall: この秒数バッチが来なければ、待たずに止める"""
    extra = feeds.extra
    groups = [shards[i::workers] for i in range(workers)]
    groups = [g for g in groups if g]
    qs = [queue.Queue(maxsize=4) for _ in groups]
    stats = [None] * len(groups)
    order = hashlib.sha256(); n_batches = 0; procs = []

    def why(t):  # 理由の行を先に。Node の末尾はスタックだけなので
        L = [x.strip() for x in t.strip().splitlines()]; e = [x for x in L if "Error" in x]
        return " / ".join(e[:2] or L[-5:])

    def run(g, i):
        q = qs[i]
        args = ["node", os.path.join(ROOT, "tools/ml/feed.mjs"), "--shards", ",".join(g), "--batch", str(batch),
                "--seed", str(seed * 1000 + i), "--epochs", str(epochs), "--buffer", str(buffer)] + ([] if shuffle else ["--no-shuffle"]) \
            + (["--keep-seed-mod", str(keep_mod)] if keep_mod else []) + ["--gae-lambda", str(gae_lambda)] + (["--extra"] if extra else []) + (["--check"] if check else []) \
            + (["--hold-seed-mod", "20", "--hold-part", hold] if hold else []) + (["--distill", distill] if distill else [])
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=1 << 20)
        procs.append(p)
        try:
            while True:
                b = read_batch(p.stdout, extra, check, bool(distill))
                if b is None:
                    break
                q.put(b)
        except Exception as e:  # feed が途中で落ちたとき。ここで受けて渡さないと、学ぶ側が永久に待つ
            p.kill(); p.wait()
            q.put(RuntimeError(f"feed が途中で落ちた（{e}）: " + why(p.stderr.read().decode())))
            return
        p.wait()
        text = p.stderr.read().decode(); err = text.strip().splitlines()
        if p.returncode != 0:
            q.put(RuntimeError("feed が失敗した: " + why(text)))
        else:
            stats[i] = json.loads(err[-1])
        q.put(None)

    ths = [threading.Thread(target=run, args=(g, i), daemon=True) for i, g in enumerate(groups)]
    for t in ths:
        t.start()
    live = list(range(len(groups)))
    try:
        while live:
            for i in list(live):
                waited = 0
                while True:
                    try:
                        b = qs[i].get(timeout=min(5, stall)); break
                    except queue.Empty:
                        waited += min(5, stall)
                        if not ths[i].is_alive() and qs[i].empty():
                            raise RuntimeError("データを渡す処理が、終わりの印なしに終わった")
                        if waited >= stall:
                            raise RuntimeError(f"データを渡す処理が {stall}秒 止まっている。待たずに止める")
                if b is None:
                    live.remove(i)
                    continue
                if isinstance(b, Exception):
                    raise b
                order.update(b["label"].tobytes()); order.update(b["oldlp"].tobytes()); n_batches += 1
                yield b
    finally:
        for p in procs:  # 途中でやめたときも、起動した処理を残さない
            if p.poll() is None: p.kill()
    feeds.last_stats = stats
    feeds.last_order = {"batches": n_batches, "orderHash": order.hexdigest()}  # 全部流し切ったときだけ


feeds.extra = False  # 版2のモデルを読んだら True にする（load_model）。版1の参照モデルは追加の数を読まないだけ


@torch.no_grad()
def evaluate(model, shards, dev, workers=4, batch=1024):
    model.eval()
    n = np.zeros(len(DKINDS) + 1); hit = np.zeros(len(DKINDS) + 1); loss_sum = 0.0
    gn = np.zeros(len(AGROUPS)); gh = np.zeros(len(AGROUPS))
    vh = model.value_head
    if vh:  # 価値の確認: 平均二乗誤差、勝ち負けの向きの当たり（引き分けを除く）、予測の10区間の較正、試合の中の位置の10区間ごとの当たり
        v_se = 0.0; v_n = 0; v_sn = 0; v_sh = 0
        cal_n = np.zeros(10); cal_p = np.zeros(10); cal_w = np.zeros(10)
        pg_n = np.zeros(10); pg_h = np.zeros(10); pg_se = np.zeros(10)
    for nb in feeds(shards, workers, batch, 0, 1, shuffle=False):
        b = to_device(nb, dev)
        if vh:
            logits, v = model(b, with_value=True)
            v = v.cpu().numpy().astype(np.float64); y = nb["val"].astype(np.float64)
            v_se += float(((v - y) ** 2).sum()); v_n += len(y)
            nz = y != 0; v_sn += int(nz.sum()); v_sh += int(((v > 0) == (y > 0))[nz].sum())
            p = (v + 1) / 2; bi = np.clip((p * 10).astype(int), 0, 9)
            np.add.at(cal_n, bi, 1); np.add.at(cal_p, bi, p); np.add.at(cal_w, bi, (y > 0).astype(float))
            gi = np.clip((nb["prog"] * 10).astype(int), 0, 9)
            np.add.at(pg_n, gi[nz], 1); np.add.at(pg_h, gi[nz], ((v > 0) == (y > 0))[nz].astype(float)); np.add.at(pg_se, gi, (v - y) ** 2)
        else:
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
    if vh:
        res["value"] = {"mse": v_se / max(1, v_n), "signAcc": v_sh / max(1, v_sn), "nonDraw": v_sn,
                        "calibration": [{"bin": i, "n": int(cal_n[i]), "meanPredWin": float(cal_p[i] / cal_n[i]), "actualWin": float(cal_w[i] / cal_n[i])}
                                        for i in range(10) if cal_n[i]],
                        "byProgress": [{"bin": i, "nNonDraw": int(pg_n[i]), "signAcc": float(pg_h[i] / max(1, pg_n[i]))} for i in range(10)]}
    return res


def is_v2(sd):
    """重みの大きさから特徴量の版を決める。どちらの版の大きさでもなければ断る"""
    D_SLOT = sd["slot2.weight"].shape[0]
    base = {"c1.weight": CAND_F + D_CARD + D_SLOT, "st1.weight": 6 * D_SLOT + len(BAGS) * D_CARD + GLOBAL_F + CTX_F + D_CARD + D_ACT}
    more = {"c1.weight": CAND2_F, "st1.weight": GLOBAL2_F}
    got = {k: sd[k].shape[1] - base[k] for k in base}
    if got == more:
        return True
    if all(v == 0 for v in got.values()):
        return False
    raise SystemExit(f"重みの大きさが特徴量のどの版とも合わない: {got}")


def load_model(path, vocab, dev, **kw):
    """保存した重みを読む。価値の頭の有無は重みの中身で決める"""
    sd = torch.load(path, map_location=dev)
    if "ttype.weight" in sd:
        m = C0M.C0(vocab["nDefs"], vocab["nActs"], vocab["cardStatic"], SIZES, **kw).to(dev)
    else:
        w = {"slot": sd["slot2.weight"].shape[0], "state": sd["st2.weight"].shape[0], "cand": sd["c1.weight"].shape[0], "head": sd["h1.weight"].shape[0],
             "value": sd["v1.weight"].shape[0] if "v1.weight" in sd else 0}
        m = Model(vocab["nDefs"], vocab["nActs"], vocab["cardStatic"], value_head="v1.weight" in sd, extra=is_v2(sd), widths=w, **kw).to(dev)
    feeds.extra = feeds.extra or m.extra
    m.load_state_dict(sd)
    return m


def new_model(arch, vocab, dev, **kw):
    """比較条件の新しい重み。arch は b0（A0 と同じ大きさ）・b・c0。どれも価値の頭と版2の特徴量つき"""
    feeds.extra = True
    if arch == "c0":
        return C0M.C0(vocab["nDefs"], vocab["nActs"], vocab["cardStatic"], SIZES, **kw).to(dev)
    return Model(vocab["nDefs"], vocab["nActs"], vocab["cardStatic"], value_head=True, extra=True, widths=WIDTHS["b" if arch == "b" else "a0"], **kw).to(dev)


def export_weights(model, vocab, path, meta):
    sd = {k: v.detach().cpu().numpy().astype(np.float32) for k, v in model.state_dict().items()}
    c0 = getattr(model, "kind", None) == "c0"
    obj = {"format": "pokeka-ml-c0" if c0 else "pokeka-ml-v1", **({"tokenVersion": 1} if c0 else {}), "featureVersion": 2 if model.extra else vocab["version"], "vocabHash": vocab["hash"], "meta": meta,
           "tensors": {k: {"shape": list(a.shape), "data": base64.b64encode(a.tobytes()).decode()} for k, a in sd.items()}}
    with open(path + ".part", "w") as f:
        json.dump(obj, f)
    os.replace(path + ".part", path)
    return file_sha(path)


def file_sha(f):
    return hashlib.sha256(open(f, "rb").read()).hexdigest()


def write_done(out, meta, files=("model.pt", "weights.json")):
    """できあがりの印。全部のファイルを書いた後に、最後に書く。これが無い（か、ハッシュが合わない）物は、途中の物として使わない"""
    f = os.path.join(out, "done.json")
    with open(f + ".part", "w") as o:
        json.dump({**meta, "files": {k: file_sha(os.path.join(out, k)) for k in files}}, o, ensure_ascii=False); o.flush(); os.fsync(o.fileno())
    os.replace(f + ".part", f)


def masked_logp(logits, legal):
    lp = Fn.log_softmax(logits, -1)
    return lp.masked_fill(~legal, 0.0)


def match_check(a, vocab, dev):
    """学ぶ前の一致の検査。集めた重みと同じ重みで、保存した判断を計算し直し、1判断ごとの差の最大を線と比べる。
    見る物: 選んだ候補の確率の対数、価値、（残した判断の）合法な候補全部の確率、合法マスクの作り直し、候補の重なり、記録のハッシュ、試合の数。
    既定では、集めた全部のファイルの全判断を見る（--match-shards で減らせるのは試し用）。
    名前の区別: maxKlCollect = 集めたときの分布と計算し直した分布の KL（ほぼ0のはず）。before.klPolicyRef・klPolicyA0 = この回りを始める前の方策と、版2b・A0 との KL。
    maxRatioDev = 計算し直した確率と集めたときの確率の比の、1からのずれ（学習で動いた比ではない）"""
    model = load_model(a.model, vocab, dev, emb_dropout=0.0); model.eval()
    # この回りを始める前の方策と、版2b（--ref）・A0（--kl-a0）との KL(今‖相手) の平均。記録だけで、止める線には使わない
    others = {k: load_model(f, vocab, dev).eval() for k, f in (("klPolicyRef", a.ref), ("klPolicyA0", a.kl_a0)) if f}; kls = dict.fromkeys(others, 0.0); ent = 0.0
    files = shard_list(a.train_dir); by_kind = np.zeros(len(DKINDS) + 1, dtype=np.int64)
    if a.match_shards: k = min(a.match_shards, len(files)); files = [files[i * len(files) // k] for i in range(k)]
    k = min(8, len(files))
    r = {"decisions": 0, "distDecisions": 0, "maxLogp": 0.0, "maxValue": 0.0, "maxDistLogp": 0.0, "maxDistProb": 0.0, "maxKlCollect": 0.0, "maxRatioDev": 0.0, "nonFinite": 0, "files": len(files), "allFiles": not a.match_shards}
    with torch.no_grad():
        for nb in feeds(files, k, 1024, 0, 1, check=True):
            b = to_device(nb, dev); lg, v = model(b, with_value=True)
            glp = masked_logp(lg, b["legal"]); pr = glp.exp() * b["legal"]; ent -= float((pr * glp).sum())
            for k_, o in others.items(): kls[k_] += float((pr * (glp - masked_logp(o(b), b["legal"]))).sum())
            lp = glp.cpu().numpy().astype(np.float64); n = len(nb["label"])
            sel = lp[np.arange(n), nb["label"].astype(int)]; old = nb["oldlp"].astype(np.float64)
            v = v.cpu().numpy().astype(np.float64); by_kind += np.bincount(np.where(nb["kind"] < 0, len(DKINDS), nb["kind"]).astype(int), minlength=len(DKINDS) + 1)
            r["nonFinite"] += int((~np.isfinite(lp)).sum() + (~np.isfinite(sel)).sum() + (~np.isfinite(v)).sum() + (~np.isfinite(nb["oldv"])).sum())
            d = np.abs(sel - old); r["maxLogp"] = max(r["maxLogp"], float(d.max())); r["maxRatioDev"] = max(r["maxRatioDev"], float(np.abs(np.exp(sel - old) - 1).max()))
            r["maxValue"] = max(r["maxValue"], float(np.abs(v - nb["oldv"]).max())); r["decisions"] += n
            has = np.isfinite(nb["dist"]).any(1)
            if has.any():
                m = nb["legal"][has].astype(bool); q = np.where(m, nb["dist"][has].astype(np.float64), 0.0); p = np.where(m, lp[has], 0.0)
                r["distDecisions"] += int(has.sum()); r["maxDistLogp"] = max(r["maxDistLogp"], float(np.abs(p - q).max()))
                pp, qq = np.exp(p) * m, np.exp(q) * m
                r["maxDistProb"] = max(r["maxDistProb"], float(np.abs(pp - qq).max())); r["maxKlCollect"] = max(r["maxKlCollect"], float(np.abs((qq * (q - p)).sum(1)).max()))
    problems = {}
    for s in feeds.last_stats:
        for key, x in (s.get("problems") or {}).items(): problems[key] = problems.get(key, 0) + x
    st = feeds.last_stats
    r["games"] = sum(s["games"] + s["droppedGames"] for s in st); r["droppedGames"] = sum(s["droppedGames"] for s in st); r["droppedDecisions"] = sum(s["droppedDecisions"] for s in st); r["distSaved"] = sum(s.get("dists", 0) for s in st)
    skipped = sum(s["single"] + s["fallback"] + s.get("badLabel", 0) for s in st)
    if skipped: problems["skippedRecord"] = skipped  # 比較系列の記録には、選ぶ余地の無い判断や置き換えの判断は入らない
    if a.match_games and r["games"] != a.match_games: problems["games"] = abs(r["games"] - a.match_games)
    r["byKind"] = {**{DKINDS[i]: int(x) for i, x in enumerate(by_kind[:-1]) if x}, **({"知らない種類": int(by_kind[-1])} if by_kind[-1] else {})}
    if a.match_plan:  # 集めた側が数えた、学習に入るはずの判断の数（全体と種類ごと）・入らない試合の数
        p = json.load(open(a.match_plan)); r["plan"] = p
        if r["decisions"] != p["decisions"]: problems["planDecisions"] = r["decisions"] - p["decisions"]
        if r["droppedGames"] != p["droppedGames"]: problems["planDropped"] = r["droppedGames"] - p["droppedGames"]
        if r["games"] != p["games"]: problems["planGames"] = r["games"] - p["games"]
        for k_ in sorted(set(r["byKind"]) | set(p["byKind"])):
            if r["byKind"].get(k_, 0) != p["byKind"].get(k_, 0): problems["planKind:" + k_] = r["byKind"].get(k_, 0) - p["byKind"].get(k_, 0)
    if r["distSaved"] != r["distDecisions"]: problems["distUnchecked"] = r["distSaved"] - r["distDecisions"]
    r["before"] = {**{k_: x / max(1, r["decisions"]) for k_, x in kls.items()}, "entropy": ent / max(1, r["decisions"])}
    r["problems"] = problems; r["tolerance"] = {"logp": a.match_tol, "value": a.match_tol_value}
    r["ok"] = bool(r["decisions"] and r["distDecisions"] and not r["nonFinite"] and not problems and r["maxLogp"] <= a.match_tol and r["maxDistLogp"] <= a.match_tol and r["maxValue"] <= a.match_tol_value)
    return r


def ppo_train(a, vocab, dev, val):
    """PPO の1回り。--model（今の方策、価値の頭つき）から始め、--train-dir の記録を --epochs 周学ぶ"""
    # 埋め込みを落とすと、集めたときの方策と確率が変わり、比（ratio）がずれる。PPO では既定で落とさない（--ppo-emb-dropout）
    if a.match_tol > 0:
        cfg = json.load(open(SCALE_CONFIG)); p, t = cfg["ppo"], cfg["tolerance"]
        want = {"match_tol": t["ppoLogp"], "match_tol_value": t["ppoValue"], "epochs": p["epochs"], "batch": p["batch"], "lr": p["lr"], "clip": p["clip"], "vf_coef": p["vfCoef"], "ent_coef": p["entCoef"], "kl_coef": p["klCoef"], "gae_lambda": p["gaeLambda"], "ppo_emb_dropout": p["dropout"]}
        diff = [f"{k}={getattr(a, k)}（固定 {x}）" for k, x in want.items() if getattr(a, k) != x]
        if diff: raise SystemExit("scale-config.json の固定した値と違う: " + "、".join(diff))
        if a.ppo_emb_dropout != 0 or a.match_shards: raise SystemExit("比較系列の PPO では、欠落（dropout）を 0 にし、全部のファイルを検査する")
        if not a.match_plan: raise SystemExit("比較系列の PPO では、集めた側の判断の数（--match-plan）が要る")
        r = match_check(a, vocab, dev); os.makedirs(a.out, exist_ok=True)
        if a.first_iter and not r["before"]["klPolicyRef"] < cfg["limits"]["klRefStop"]: r["ok"] = False; r["problems"]["startKlRef"] = r["before"]["klPolicyRef"]
        with open(os.path.join(a.out, "match-check.json"), "w") as f: json.dump(r, f)
        print(json.dumps({"event": "matchCheck", **r}), flush=True)
        if not r["ok"]:
            raise SystemExit("集めたときの確率と、学ぶ側の確率が合わない。重みを更新せずに止める")
    model = load_model(a.model, vocab, dev, emb_dropout=a.ppo_emb_dropout)
    if not model.value_head:
        raise SystemExit("--model に価値の頭が無い")
    ref = load_model(a.ref, vocab, dev); ref.eval()
    for p_ in ref.parameters():
        p_.requires_grad_(False)
    os.makedirs(a.out, exist_ok=True)
    log = open(os.path.join(a.out, "train-log.jsonl"), "a")
    t0 = time.time()
    def emit(o):
        o["t"] = round(time.time() - t0, 1); line = json.dumps(o, ensure_ascii=False); print(line, flush=True); log.write(line + "\n"); log.flush()
    emit({"event": "start", "mode": "ppo", "device": str(dev), "args": vars(a), "vocabHash": vocab["hash"], "torch": torch.__version__})
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4)
    train = shard_list(a.train_dir)
    step, seen = 0, 0
    # klRef: 今の方策と版2b の KL（損失に入れる）。approxKlOld: 集めたときの方策から動いた量（確率の対数の差の平均。負にもなる）。
    # klCollect: 同じ物の、負にならない推定（比 − 1 − 比の対数）。ratioMean・ratioMax: 集めたときからの確率の比。klA0: 今の方策と A0 の KL（50歩に1回だけ。別に集計）
    keys = ["loss", "pg", "vloss", "entropy", "klRef", "approxKlOld", "klCollect", "ratioMean", "clipFrac", "advMean", "retMean"]
    a0 = load_model(a.kl_a0, vocab, dev).eval() if a.kl_a0 else None; ka = [0.0, 0]; ratio_max = 0.0
    run = {k: 0.0 for k in keys}; run_n = 0; tot = {k: 0.0 for k in keys}; tot_n = 0
    v_pred, v_ret = [], []
    skipped_small = 0
    for nb in feeds(train, a.workers, a.batch, a.seed, a.epochs, gae_lambda=a.gae_lambda):
        if len(nb["label"]) < 2:
            # 1判断だけのバッチは利得の標準偏差が NaN になり、重みが壊れる（WP2-PPO-4C の m036）。学ばずに飛ばす。
            skipped_small += 1; continue
        b = to_device(nb, dev)
        logits, v = model(b, with_value=True)
        lpa = masked_logp(logits, b["legal"])
        lp = lpa.gather(1, b["label"].unsqueeze(1)).squeeze(1)
        adv = b["adv"]; adv_n = (adv - adv.mean()) / (adv.std() + 1e-8)
        ratio = torch.exp(lp - b["oldlp"])
        pg = -torch.min(ratio * adv_n, ratio.clamp(1 - a.clip, 1 + a.clip) * adv_n).mean()
        vloss = Fn.mse_loss(v, b["ret"])
        p = lpa.exp() * b["legal"]
        ent = -(p * lpa).sum(-1).mean()
        with torch.no_grad():
            lref = masked_logp(ref(b), b["legal"])
        kl = (p * (lpa - lref)).sum(-1).mean()
        loss = pg + a.vf_coef * vloss - a.ent_coef * ent + a.kl_coef * kl
        if not torch.isfinite(loss):
            raise RuntimeError(f"PPO の損失が有限でない（step {step + 1}、バッチ {len(nb['label'])} 判断）。重みを書かずに止める")
        opt.zero_grad(set_to_none=True); loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step(); step += 1; n = len(nb["label"]); seen += n
        with torch.no_grad():
            vals = {"loss": loss.item(), "pg": pg.item(), "vloss": vloss.item(), "entropy": ent.item(), "klRef": kl.item(),
                    "approxKlOld": (b["oldlp"] - lp).mean().item(), "klCollect": (ratio - 1 - (lp - b["oldlp"])).mean().item(), "ratioMean": ratio.mean().item(), "clipFrac": ((ratio - 1).abs() > a.clip).float().mean().item(),
                    "advMean": adv.mean().item(), "retMean": b["ret"].mean().item()}
            ratio_max = max(ratio_max, ratio.max().item())
            if a0 is not None and (step == 1 or step % 50 == 0):
                ka[0] += (p * (lpa - masked_logp(a0(b), b["legal"]))).sum(-1).mean().item(); ka[1] += 1
        for k in keys:
            run[k] += vals[k] * n; tot[k] += vals[k] * n
        run_n += n; tot_n += n
        if len(v_pred) < 200:
            v_pred.append(v.detach().cpu().numpy()); v_ret.append(nb["ret"].copy())
        if step == 1 or step % 200 == 0:
            emit({"event": "train", "step": step, "seen": seen, **{k: run[k] / run_n for k in keys}})
            run = {k: 0.0 for k in keys}; run_n = 0
        if a.max_ppo_steps and step >= a.max_ppo_steps:
            break
    vp = np.concatenate(v_pred) if v_pred else np.zeros(1); vr = np.concatenate(v_ret) if v_ret else np.zeros(1)
    ev = float(1 - np.var(vr - vp) / max(1e-8, np.var(vr)))
    emit({"event": "trainStats", "stats": getattr(feeds, "last_stats", None), "steps": step, "seen": seen, "skippedSmallBatches": skipped_small, "order": getattr(feeds, "last_order", None),
          "params": sum(p.numel() for p in model.parameters()),
          "mean": {**{k: tot[k] / max(1, tot_n) for k in keys}, "ratioMax": ratio_max, **({"klA0": ka[0] / ka[1]} if ka[1] else {})}, "valueExplainedVar": ev})
    torch.save(model.state_dict(), os.path.join(a.out, "model.pt"))
    if val:
        emit({"event": "val", "final": True, **evaluate(model, val, dev)})
    h = export_weights(model, vocab, os.path.join(a.out, "weights.json"), {"ppo": True, "steps": step, "seen": seen, "args": vars(a)})
    emit({"event": "exported", "weightsSha256": h})
    log.flush(); write_done(a.out, {"kind": "ppo", "from": file_sha(a.model), "seed": a.seed, "steps": step, "seen": seen})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--train-dir"); ap.add_argument("--val-dir"); ap.add_argument("--out")
    ap.add_argument("--epochs", type=int, default=2); ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--batch", type=int, default=512); ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--seed", type=int, default=1); ap.add_argument("--eval-every", type=int, default=10000)
    ap.add_argument("--max-steps", type=int, default=0); ap.add_argument("--eval-only", action="store_true")
    ap.add_argument("--model")
    ap.add_argument("--dump-logits"); ap.add_argument("--dump-n", type=int, default=2000); ap.add_argument("--dump-shard"); ap.add_argument("--dump-f64", action="store_true")
    ap.add_argument("--init-arch", choices=["b0", "b", "c0"])  # 比較条件の新しい重みを作って書くだけ（学習しない）
    ap.add_argument("--dump-layers")  # --dump-logits と同じ判断の、層ごとの値（float64）
    ap.add_argument("--export-only", action="store_true")
    ap.add_argument("--keep-seed-mod", type=int, default=0)  # 学習のデータだけ、シード % M == 0 の試合に絞る（WP2-TRAIN-3。確認データには使わない）
    ap.add_argument("--group-weights", default="")  # 例 attachEnergy=3,attack=3,retreat=3。教師の手がその群の番の行動の判断の損失に掛ける（WP2-TRAIN-4）
    ap.add_argument("--est-decisions", type=int, default=32_000_000)  # 学習率の下げ方の長さ（1周の判断の数の見込み）
    ap.add_argument("--value-head", action="store_true")  # 案4 段4A: 価値の頭を足して一緒に学ぶ
    ap.add_argument("--value-weight", type=float, default=0.5)
    ap.add_argument("--init")  # 学習の初めの重み（方策の部分。価値の頭が無ければ新しく作る）
    ap.add_argument("--emb-dropout", type=float, default=0.1)  # カードの埋め込みを学習中に落とす割合（設計 5.3 の2）
    ap.add_argument("--ppo", action="store_true"); ap.add_argument("--ref"); ap.add_argument("--kl-a0")
    ap.add_argument("--clip", type=float, default=0.2); ap.add_argument("--vf-coef", type=float, default=0.5)
    ap.add_argument("--ent-coef", type=float, default=0.01); ap.add_argument("--kl-coef", type=float, default=0.1)
    ap.add_argument("--gae-lambda", type=float, default=0.95); ap.add_argument("--ppo-emb-dropout", type=float, default=0.0)
    ap.add_argument("--max-ppo-steps", type=int, default=0)
    # 学ぶ前の一致の検査（PPO）。1判断ごとの差の最大がこの線を超えたら、更新せずに止める。0 は検査しない
    ap.add_argument("--match-tol", type=float, default=0.0); ap.add_argument("--match-tol-value", type=float, default=0.0)
    ap.add_argument("--match-shards", type=int, default=0); ap.add_argument("--match-games", type=int, default=0); ap.add_argument("--match-only", action="store_true")
    ap.add_argument("--match-plan"); ap.add_argument("--first-iter", action="store_true")  # first-iter: 系列の1回り目。版2b との KL が線（0.5）以上なら、更新せずに止める
    a = ap.parse_args()
    torch.manual_seed(a.seed); np.random.seed(a.seed)
    dev = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
    vocab = vocab_info()
    if a.init_arch:
        m = new_model(a.init_arch, vocab, "cpu"); os.makedirs(a.out, exist_ok=True)
        torch.save(m.state_dict(), os.path.join(a.out, "model.pt"))
        by = {}
        for k, p_ in m.named_parameters(): by[k.split(".")[0]] = by.get(k.split(".")[0], 0) + p_.numel()
        print(json.dumps({"arch": a.init_arch, "seed": a.seed, "params": sum(by.values()), "byPart": by,
                          "weightsSha256": export_weights(m, vocab, os.path.join(a.out, "weights.json"), {"arch": a.init_arch, "initSeed": a.seed})}))
        return
    model = Model(vocab["nDefs"], vocab["nActs"], vocab["cardStatic"], emb_dropout=a.emb_dropout, value_head=a.value_head).to(dev)
    val = shard_list(a.val_dir) if a.val_dir else []
    if a.dump_logits:
        # JS と Python の一致の確認用。1つのシャードの先頭から順に（入れ替えなし）、CPU で点数を出す。
        # --dump-f64: float64 で計算する（2026-12-20 から、一致の確認はこちらと比べる。float32 は点数が大きいと丸めの差が 10^-4 を超えるため）
        # 価値の頭がある重みでは、1行を {"s": 点数, "v": 価値} にする
        model = load_model(a.model, vocab, "cpu"); model.eval()
        if a.dump_f64: model = model.double()
        rows = []; layers = []
        with torch.no_grad():
            for nb in feeds([a.dump_shard], 1, 256, 0, 1, shuffle=False):
                bt = to_device(nb, "cpu")
                if a.dump_f64:
                    for k in ("slotF", "globalF", "ctxF", "candF") + (("globalX", "candX") if "globalX" in bt else ()): bt[k] = bt[k].double()
                if model.value_head:
                    tr = [] if a.dump_layers else None
                    lg, vv = model(bt, with_value=True, **({"trace": tr} if tr is not None else {}))
                    if tr is not None:
                        # ある所だけを、並びの順に（C0 のトークンは印のある所、候補は合法な所、A0 の形の場は全部）
                        for i in range(min(lg.shape[0], a.dump_n - len(layers))):
                            o = {}
                            for it in tr:
                                k, t = it[0], it[1][i]
                                if t.shape[0] == lg.shape[1] and (k in ("cand", "head") or k.startswith("dec")): t = t[bt["legal"][i]]
                                elif len(it) > 2: t = t[it[2][i]]
                                o[k] = [t.shape[0], base64.b64encode(t.numpy().astype(np.float64).tobytes()).decode()]
                            layers.append(o)
                    lg = lg.numpy(); vv = vv.numpy()
                else:
                    lg = model(bt).numpy(); vv = None
                for i in range(lg.shape[0]):
                    if len(rows) >= a.dump_n: break
                    sc = [None if not np.isfinite(x) else float(x) for x in lg[i]]
                    rows.append(sc if vv is None else {"s": sc, "v": float(vv[i])})
                if len(rows) >= a.dump_n: break
        with open(a.dump_logits, "w") as f:
            json.dump(rows, f)
        if a.dump_layers:
            with open(a.dump_layers, "w") as f:
                json.dump(layers, f)
        print(json.dumps({"dumped": len(rows)}))
        return
    if a.export_only:
        model = load_model(a.model, vocab, dev)
        os.makedirs(a.out, exist_ok=True)
        print(json.dumps({"weightsSha256": export_weights(model, vocab, os.path.join(a.out, "weights.json"), {"from": a.model})}))
        return
    if a.match_only:
        r = match_check(a, vocab, dev); print(json.dumps(r)); raise SystemExit(0 if r["ok"] else 1)
    if a.ppo:
        return ppo_train(a, vocab, dev, val)
    if a.eval_only:
        model = load_model(a.model, vocab, dev)
        print(json.dumps(evaluate(model, val, dev), ensure_ascii=False))
        return
    os.makedirs(a.out, exist_ok=True)
    train = shard_list(a.train_dir)
    log = open(os.path.join(a.out, "train-log.jsonl"), "a")
    def emit(o):
        o["t"] = round(time.time() - t0, 1); line = json.dumps(o, ensure_ascii=False); print(line, flush=True); log.write(line + "\n"); log.flush()
    t0 = time.time()
    if a.init:
        missing, unexpected = model.load_state_dict(torch.load(a.init, map_location=dev), strict=False)
        if unexpected or any(not k.startswith(("v1.", "v2.")) for k in missing):
            raise SystemExit(f"初めの重みが合わない: missing={missing} unexpected={unexpected}")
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
    step, seen, run_loss, run_hit, run_n, run_vloss = 0, 0, 0.0, 0, 0, 0.0
    for nb in feeds(train, a.workers, a.batch, a.seed, a.epochs, keep_mod=a.keep_seed_mod):
        b = to_device(nb, dev)
        if a.value_head:
            logits, v = model(b, with_value=True)
        else:
            logits = model(b)
        if gw is None:
            loss = Fn.cross_entropy(logits, b["label"])
        else:
            w = gw[(b["grp"] + 1).clamp(min=0)]
            loss = (Fn.cross_entropy(logits, b["label"], reduction="none") * w).sum() / w.sum()
        if a.value_head:
            vloss = Fn.mse_loss(v, b["val"])
            run_vloss += vloss.item() * len(nb["label"])
            loss = loss + a.value_weight * vloss
        opt.zero_grad(set_to_none=True); loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step(); sched.step(); step += 1; seen += len(nb["label"])
        run_loss += loss.item() * len(nb["label"]); run_hit += (logits.argmax(-1) == b["label"]).sum().item(); run_n += len(nb["label"])
        if step % 500 == 0:
            o = {"event": "train", "step": step, "seen": seen, "loss": run_loss / run_n, "agreement": run_hit / run_n, "lr": sched.get_last_lr()[0]}
            if a.value_head: o["valueMse"] = run_vloss / run_n
            emit(o)
            run_loss, run_hit, run_n, run_vloss = 0.0, 0, 0, 0.0
        if step % a.eval_every == 0:
            emit({"event": "val", "step": step, **evaluate(model, val, dev)})
            torch.save(model.state_dict(), os.path.join(a.out, "model.pt"))
        if a.max_steps and step >= a.max_steps:
            break
    emit({"event": "trainStats", "stats": getattr(feeds, "last_stats", None), "steps": step, "seen": seen})
    torch.save(model.state_dict(), os.path.join(a.out, "model.pt"))
    if not val:
        raise SystemExit("--val-dir が要る")
    final = evaluate(model, val, dev)
    emit({"event": "val", "step": step, "final": True, **final})
    h = export_weights(model, vocab, os.path.join(a.out, "weights.json"), {"steps": step, "seen": seen, "args": vars(a)})
    emit({"event": "exported", "weightsSha256": h})


if __name__ == "__main__":
    main()
