# モデル拡大の比較条件 C0（Transformer 約70万級）。入力は A0（d005-2、特徴量の版2）と同じ配列だけで、トークンはモデルの中で作る。
# 仕様: docs/cpu-ml-scaling-stage0-2026-12-28.md 第2・3節。JS の順伝播は c0.mjs（同じ計算）。
import torch
import torch.nn as nn
import torch.nn.functional as Fn

D, HEADS, FFN, ENC, DEC, D_CARD, D_ACT, D_VALUE = 128, 4, 320, 3, 1, 32, 16, 128
EPS = 1e-5
# 種類の番号: 全体, 文脈, スタジアム, 自分の前, 自分のベンチ, 相手の前, 相手のベンチ, 手札, 相手の既知の手札, 自分のトラッシュ, 相手のトラッシュ, 山札に確実にある分, サイド
N_TYPES = 13
T_GLOBAL, T_CTX, T_STAD, T_SA, T_SB, T_OA, T_OB, T_HAND, T_OPPH, T_STR, T_OTR, T_DECK, T_PRIZE = range(N_TYPES)


class Attn(nn.Module):
    """自己注意・交差注意。マスクは「見てよい所」が True"""
    def __init__(self):
        super().__init__()
        self.q = nn.Linear(D, D); self.k = nn.Linear(D, D); self.v = nn.Linear(D, D); self.o = nn.Linear(D, D)

    def forward(self, x, mem, mask):
        B, N, _ = x.shape; M = mem.shape[1]; h = D // HEADS
        q = self.q(x).view(B, N, HEADS, h).transpose(1, 2)
        k = self.k(mem).view(B, M, HEADS, h).transpose(1, 2)
        v = self.v(mem).view(B, M, HEADS, h).transpose(1, 2)
        a = (q @ k.transpose(-1, -2)) / h ** 0.5
        a = a.masked_fill(~mask[:, None, None, :], float("-inf")).softmax(-1)
        return self.o((a @ v).transpose(1, 2).reshape(B, N, D))


class Block(nn.Module):
    def __init__(self, cross):
        super().__init__()
        self.cross = cross
        self.n1 = nn.LayerNorm(D, eps=EPS); self.n2 = nn.LayerNorm(D, eps=EPS)
        self.att = Attn(); self.f1 = nn.Linear(D, FFN); self.f2 = nn.Linear(FFN, D)

    def forward(self, x, mem, mask, drop):
        y = self.n1(x)
        x = x + drop(self.att(y, mem if self.cross else y, mask))
        return x + drop(self.f2(Fn.relu(self.f1(self.n2(x)))))


class C0(nn.Module):
    kind = "c0"

    def __init__(self, n_defs, n_acts, card_static, sizes, emb_dropout=0.1, value_head=True, dropout=0.0):
        super().__init__()
        self.S = S = sizes  # features.mjs の大きさ（train.py から渡す）
        self.extra = True; self.value_head = value_head; self.emb_dropout = emb_dropout; self.dropout = dropout
        self.E = nn.Embedding(n_defs, D_CARD); nn.init.normal_(self.E.weight, std=0.02)
        self.register_buffer("static", torch.tensor(card_static))
        self.Ws = nn.Linear(S["CARD_F"], D_CARD)
        self.A = nn.Embedding(n_acts, D_ACT); nn.init.normal_(self.A.weight, std=0.02)
        self.ttype = nn.Embedding(N_TYPES, D); nn.init.normal_(self.ttype.weight, std=0.02)
        self.tG = nn.Linear(S["GLOBAL_F"] + S["GLOBAL2_F"], D)
        self.tX = nn.Linear(S["CTX_F"] + D_ACT, D)
        self.tS = nn.Linear(S["SLOT_F"] + 2 * D_CARD, D)
        self.tB = nn.Linear(D_CARD + 1, D)
        self.tC = nn.Linear(S["CAND_F"] + D_CARD + S["CAND2_F"] + D, D)
        self.enc = nn.ModuleList([Block(False) for _ in range(ENC)])
        self.dec = nn.ModuleList([Block(True) for _ in range(DEC)])
        self.ne = nn.LayerNorm(D, eps=EPS); self.nd = nn.LayerNorm(D, eps=EPS)
        self.h1 = nn.Linear(D, 1)
        if value_head:
            self.v1 = nn.Linear(D, D_VALUE); self.v2 = nn.Linear(D_VALUE, 1)

    def card(self, idx):
        e = self.E(idx)
        if self.training and self.emb_dropout > 0:
            e = e * (torch.rand(idx.shape + (1,), device=idx.device) >= self.emb_dropout)
        return (e + self.Ws(self.static[idx])) * (idx > 0).unsqueeze(-1)

    def tokens(self, b):
        """盤面のトークン (B, T, D) と、ある所の印 (B, T)。場は並び 2〜19 にあり、候補が指す"""
        S, B = self.S, b["slotF"].shape[0]
        ty = self.ttype.weight
        act = self.A(b["idx"][:, 1]) * (b["idx"][:, 1:2] > 0)
        one = torch.ones(B, 1, dtype=torch.bool, device=b["slotF"].device)
        g = self.tG(torch.cat([b["globalF"], b["globalX"]], -1)) + ty[T_GLOBAL]
        c = self.tX(torch.cat([b["ctxF"], act], -1)) + ty[T_CTX]
        slotT = ty[torch.tensor([T_SA] + [T_SB] * 8 + [T_OA] + [T_OB] * 8, device=ty.device)]
        sl = self.tS(torch.cat([b["slotF"], self.card(b["slotIdx"][:, :, 0]), self.card(b["slotIdx"][:, :, 1])], -1)) + slotT
        zero1 = lambda v: torch.cat([v, torch.zeros(v.shape[:-1] + (1,), device=v.device, dtype=v.dtype)], -1)
        st = self.tB(zero1(self.card(b["idx"][:, 0]))) + ty[T_STAD]
        toks = [g[:, None], c[:, None], sl, st[:, None]]
        mask = [one, one, b["slotF"][:, :, 0] > 0, b["idx"][:, 0:1] > 0]
        o = 0
        for (name, n) in S["BAGS"]:
            ix = b["bags"][:, o:o + n]; o += n
            if name in ("selfHand", "oppKnownHand"):  # 同じ札は1つのトークンにまとめ、枚数を足す
                eq = (ix[:, :, None] == ix[:, None, :])
                first = ~(torch.tril(eq, -1).any(-1)) & (ix > 0)
                cnt = eq.sum(-1, keepdim=True).to(b["slotF"].dtype) / 4
                toks.append(self.tB(torch.cat([self.card(ix), cnt], -1)) + ty[T_HAND if name == "selfHand" else T_OPPH]); mask.append(first)
            else:  # 残りの袋は、A0 と同じ「カードのベクトルの和 ÷ 10」を1つのトークンにする
                t = {"selfTrash": T_STR, "oppTrash": T_OTR, "selfDeck": T_DECK, "selfPrizes": T_PRIZE}[name]
                toks.append((self.tB(zero1(self.card(ix).sum(1) / 10.0)) + ty[t])[:, None]); mask.append((ix > 0).any(1, keepdim=True))
        return torch.cat(toks, 1), torch.cat(mask, 1)

    def forward(self, b, with_value=False, trace=None):
        drop = (lambda x: Fn.dropout(x, self.dropout, self.training)) if self.dropout else (lambda x: x)
        x, mask = self.tokens(b)
        # 手札などの空きを詰めて、バッチの中のいちばん長い所までにする（場 2〜19 の位置は変えない）
        tail = mask[:, 20:]; order = tail.to(torch.int8).argsort(dim=1, descending=True, stable=True)
        n = int(tail.sum(1).max())
        order = order[:, :n]
        x = torch.cat([x[:, :20], x[:, 20:].gather(1, order[:, :, None].expand(-1, -1, D))], 1)
        mask = torch.cat([mask[:, :20], tail.gather(1, order)], 1)
        note = (lambda k, v: trace.append((k, v, mask))) if trace is not None else (lambda k, v: None)
        note("tokens", x)
        for i, l in enumerate(self.enc):
            x = l(x, None, mask, drop); note(f"enc{i}", x)
        x = self.ne(x) * mask.unsqueeze(-1); note("encOut", x)
        ref = b["candIdx"][:, :, 1]  # 0 は無し、1〜18 が場
        hz = torch.cat([torch.zeros_like(x[:, :1]), x[:, 2:20]], 1)
        sref = hz.gather(1, ref.unsqueeze(-1).expand(-1, -1, D))
        q = self.tC(torch.cat([b["candF"], self.card(b["candIdx"][:, :, 0]), b["candX"], sref], -1)); note("cand", q)
        for i, l in enumerate(self.dec):
            q = l(q, x, mask, drop); note(f"dec{i}", q)
        logits = self.h1(self.nd(q)).squeeze(-1).masked_fill(~b["legal"], float("-inf"))
        if not with_value:
            return logits
        return logits, torch.tanh(self.v2(Fn.relu(self.v1(x[:, 0]))).squeeze(-1))
