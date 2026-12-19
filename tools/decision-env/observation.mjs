// 観測（allowlist）と決定的トラッカー（WP-1B B6）。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第3.1節〜第3.3節・第3.8節
//
// 観測は projectView の複製を使わず、ここに書いた項目だけを新しく組み立てる（ALLOWLIST）。書いていない項目は入らない。
// 観測は判断する側（viewer）から見た形にする: 自分（self）と相手（opp）。'you'/'cpu' の区別は入れない。
//
// トラッカーは、試合の途中で viewer が正当に知った事実を覚える。項目ごとに情報の出所（SOURCES）を付ける。
// 覚え方の決まり:
//   - トラッカーは、ログの1行ごと・判断の点ごと・シャッフルごとに、前の時点からの各領域（手札・サイド・山札・公開の場所）の
//     出入りを比べて更新する。カードがどこへ動いたかは、viewer から見えること（行き先が公開の場所か、その名前、枚数）だけで決める。
//     例: 相手の手札から公開の場所（トラッシュ・場）へ出たカードは名前が分かる。山札など見えない場所へ出たら、どれが出たか分からない。
//   - 内部の物の同一性は、「出入りがあったか」「どこへ行ったか」を知るためだけに使う。分からないはずのことを覚えないよう、
//     見えない場所への出入りがあったら、関係する記憶は消す（失効）。
//   - 初期のモデル入力は、事実（現在公開・過去公開・決定的に導出）と下限・上限だけ。確率の推定は作らない（別チャネルで後で足す）。
//     対面既知の条件の情報（相手のデッキリスト）は observationMode が "opponentKnown" のときだけ入れる。特権情報は入れない。
import crypto from "node:crypto";

export const OBS_SCHEMA = 1;

/** 情報の出所（仕様書 第3.1節の表） */
export const SOURCES = {
  current: "現在公開されている事実",
  past: "過去に公開された事実",
  derived: "公開情報から決定的に導ける事実",
  bound: "下限・上限",
  estimate: "確率の推定（初期のモデル入力には入れない。作らない）",
  matchupKnown: "対面既知の条件でだけ使える情報",
  privileged: "特権情報（入れない）",
};

/**
 * allowlist（観測に入れる項目）。キーは観測の中の場所。出所と、何から作るか。
 * 試験（card-db/test/decision-env-b6.test.mjs）で、観測の項目がこの一覧と一致すること、各項目に正例があることを確かめる。
 */
export const ALLOWLIST = {
  "global.turn": { source: "current", from: "S.turn" },
  "global.isMyTurn": { source: "current", from: "S.phase（手番の側）" },
  "global.iAmFirst": { source: "current", from: "S.firstPlayer" },
  "global.setupComplete": { source: "current", from: "S.setupComplete" },
  "global.matchPhase": { source: "current", from: "S.matchPhase（通常・タイブレーク）" },
  "global.firstTurnAttackBan": { source: "current", from: "S.attackBanFor（先攻1番目のワザ禁止）" },
  "global.stadium": { source: "current", from: "S.stadium・S.stadiumOwner・S.stadiumPartner（2枚組のスタジアムのもう1枚）" },
  "global.turnFlags": { source: "current", from: "S.turnActions（この番にワザ・ドロー・にげる）、S.otsukaiUsed" },
  "global.itemBan": { source: "current", from: "S.catalogItemBan（グッズ禁止）" },
  "global.damageMods": { source: "current", from: "S.__damageMods（継続するダメージの増減）" },
  "global.mulligans": { source: "past", from: "S.setup.mulliganYou・mulliganCpu・extraYou・extraCpu" },
  "self.hand": { source: "current", from: "自分の手札の中身（定義の順に並べる。手札の並びは入れない）" },
  "self.handCount": { source: "current", from: "自分の手札の枚数" },
  "opp.handCount": { source: "current", from: "相手の手札の枚数" },
  "self.deckCount": { source: "current", from: "山札の枚数" },
  "opp.deckCount": { source: "current", from: "山札の枚数" },
  "self.prizeCount": { source: "current", from: "サイドの枚数" },
  "opp.prizeCount": { source: "current", from: "サイドの枚数" },
  "self.field": { source: "current", from: "バトル場・ベンチ（名前、HP、ダメージ、特殊状態、エネルギー、どうぐ、進化元、場に出た番、特性の使用、ワザ・にげるの禁止、ダメージの軽減）" },
  "opp.field": { source: "current", from: "同上（準備で裏向きの間は数だけ）" },
  "self.trash": { source: "current", from: "トラッシュの中身と順" },
  "opp.trash": { source: "current", from: "トラッシュの中身と順" },
  "self.turnUsage": { source: "current", from: "サポート・エネルギーの手貼り・スタジアムの使用、使った特性・手札の特性・付与された行動（使った時点の番号）、対戦中1回の効果" },
  "opp.turnUsage": { source: "current", from: "同上" },
  "self.events": { source: "past", from: "使ったサポート（番号つき）、きぜつしたポケモン、相手の番のきぜつの印" },
  "opp.events": { source: "past", from: "同上" },
  "history": { source: "past", from: "S.moveHistory の直近12手（手番の側、種類、カード名、ワザ名、公開の対象。手札の位置・選んだ物は入れない）" },
  "tracker.selfDeck": { source: "derived/bound", from: "自分のデッキリスト − 見えている所。サイドの中身が確定していれば山札の中身は確定（derived）、無ければ名前ごとの下限・上限（bound）" },
  "tracker.selfPrizes": { source: "derived", from: "山札全体を見た時点（サーチ）で確定したサイドの中身。取ったら引く。見えない出入りで失効" },
  "tracker.deckTop": { source: "past", from: "山札の上を見た結果（上から順）。引いたら前から減る。シャッフル・見えない出入りで失効" },
  "tracker.oppSeenMin": { source: "bound", from: "相手のカードを同時に見た枚数の最大（相手のデッキに少なくともある枚数）" },
  "tracker.oppKnownHand": { source: "past", from: "相手の手札に入ったのを見たカード（公開して加えた、公開の場所から戻った）。公開の場所へ出たら引く。見えない場所への出入りで失効" },
  "tracker.oppRevealedHands": { source: "past", from: "公開された相手の手札（マリガン）。その時点の記録" },
  "tracker.lastAttacks": { source: "past", from: "両側の直前のワザ（番号、ポケモン、ワザ名）" },
  "decision": { source: "current", from: "判断の種別・小区分・発生源・効果の文脈・選択の制約・選択済み・繰り返しの番号（判断ごと）" },
  "opponentDeckList": { source: "matchupKnown", from: "相手のデッキリスト（observationMode が opponentKnown のときだけ）" },
};

/** 観測に入れないもの（確認用。仕様書 第3.1節の「外す項目」と第3.4節の非公開の部分） */
export const EXCLUDED = [
  "相手の手札の中身", "両側の山札の中身と順（自分の山札は tracker.selfDeck の名前と枚数だけ）", "サイドの中身と位置（自分の確定分は名前と枚数だけ）",
  "乱数の種と状態（S.rngSeed、S.rngState。未来の乱数）", "pending の中身（候補は decision とは別に candidates として出す）",
  "prizeInfo（G-L08 の記憶。トラッカーが自分で作る）", "内部の印（heldPromotion、knockedOut、koByCounters、koQueue、catalogAfterKO、catalogDeferredFinish など）",
  "手札の並び・手の手札の位置（handIndex）", "matchId・seriesId・pendingSeq などの識別子", "分析ログ（prizeCheck、koPrizes）",
];

// ---------- 小道具 ----------
const other = (k) => (k === "you" ? "cpu" : "you");
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = canon(v[k]); return o; }
  return v;
}
export function hashOf(v) { return crypto.createHash("sha256").update(JSON.stringify(canon(v))).digest("hex"); }
const plain = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
function bag(names) { const m = {}; for (const n of names) if (n) m[n] = (m[n] || 0) + 1; return m; }
function bagList(m) { return Object.keys(m).sort().filter((k) => m[k] > 0).map((k) => ({ name: k, count: m[k] })); }
function defId(win, name) { return (win.catalogDefinitionId && win.catalogDefinitionId(name)) || "name:" + name; }
function sortCards(win, names) { return names.slice().sort((a, b) => { const x = defId(win, a), y = defId(win, b); return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0; }); }

/** 場のポケモンの公開されている物（カードの名前の列）。ポケモン自身・進化元・エネルギー・どうぐ */
function pokeCards(p) {
  if (!p) return [];
  const out = [{ ref: p, name: p.name }];
  for (const n of p.evo || []) out.push({ ref: null, name: typeof n === "string" ? n : n && n.name });
  for (const e of p.energies || []) out.push({ ref: e, name: e.name });
  if (p.tool) out.push({ ref: p.tool, name: p.tool.name });
  return out;
}
/** その側の公開の場所にあるカード（場・トラッシュ・その側が持ち主のスタジアム） */
function publicCards(S, k) {
  const sd = S[k], out = [];
  for (const p of [sd.active, ...(sd.bench || [])]) out.push(...pokeCards(p));
  for (const c of sd.trash || []) out.push({ ref: c, name: c.name });
  if (S.stadium && S.stadiumOwner === k) {
    out.push({ ref: null, name: S.stadium });
    if (S.stadiumPartner) out.push({ ref: null, name: S.stadiumPartner }); // 2枚組のスタジアムは2枚とも場に出ている
  }
  return out;
}

// ---------- 決定的トラッカー ----------

/**
 * 1試合ぶん（S.matchId が変わったら作り直す。タイブレークは別の試合）。両側の viewer の記憶を持つ。
 * deckLists: { you: [{name, count}], cpu: [...] }（自分のデッキリストは自分にとって事実）
 */
export class Tracker {
  constructor(deckLists) {
    this.deckLists = deckLists;
    this.matchId = null;
    this.stats = { updates: 0, searches: 0, lookTops: 0, shuffles: 0, invalidations: {} };
  }
  _inv(why) { this.stats.invalidations[why] = (this.stats.invalidations[why] || 0) + 1; }
  _reset(S) {
    this.matchId = S.matchId;
    this.v = {};
    for (const k of ["you", "cpu"]) {
      this.v[k] = {
        prizeKnown: null, // 自分のサイドの中身（名前→枚数）。null は未確定
        prizeRefs: S[k].prizes.slice(),
        deckTop: { you: null, cpu: null }, // 山札の上の記憶（上から順の物）。キーは山札の持ち主
        oppKnown: {}, // 相手の手札に確実にある物（名前→枚数）
        oppHandRefs: S[other(k)].hand.slice(),
        oppSeenMin: {}, // 相手のデッキに少なくともある枚数
        oppRevealed: [], // 公開された相手の手札（マリガン）
        recentCame: [], // 直前の出入りで相手の手札に入った、まだ分からないカード（{ref, ttl}。後から来る公開の行と突き合わせる）
        pendingReveal: [], // 公開されたが、まだ手札に入ったのを見ていない名前（{name, ttl}。公開の直後の出入りでだけ使い、すぐ失効させる）
      };
    }
    this.publicRefs = this._publicRefSet(S);
    this.publicBags = { you: bag(publicCards(S, "you").map((c) => c.name)), cpu: bag(publicCards(S, "cpu").map((c) => c.name)) };
  }
  _publicRefSet(S) { const s = new Set(); for (const k of ["you", "cpu"]) for (const c of publicCards(S, k)) if (c.ref) s.add(c.ref); return s; }
  _ensure(win) {
    const S = win.S;
    if (!this.norm) { // デッキリストの名前を、試合の中のカードの名前にそろえる（例: 「オーガポンex（みどりのめん）」→「オーガポン みどりのめんex」）
      const f = typeof win.normalizeCardName === "function" ? (n) => win.normalizeCardName(n) : (n) => n;
      this.norm = f;
      for (const k of ["you", "cpu"]) this.deckLists[k] = this.deckLists[k].map((c) => ({ name: f(c.name), count: c.count || 1 }));
    }
    if (S && S.matchId !== this.matchId) this._reset(S);
  }
  /** 盤面ができあがっているか（newGame の途中では片側しか無いことがある） */
  static ready(S) { return !!(S && S.matchId !== "lookahead" && S.you && S.cpu && S.you.hand && S.cpu.hand); }

  /** 前の時点からの出入りを見て、記憶を更新する */
  update(win) {
    const S = win.S;
    if (!Tracker.ready(S)) return;
    this._ensure(win);
    this.stats.updates++;
    const pubNow = this._publicRefSet(S);
    const bagsNow = { you: bag(publicCards(S, "you").map((c) => c.name)), cpu: bag(publicCards(S, "cpu").map((c) => c.name)) };
    // 公開の場所に新しく現れた名前（ポケモンを場に出すと、エンジンは手札のカードとは別の物を作るので、物では追えない）
    const appeared = {};
    for (const k of ["you", "cpu"]) { appeared[k] = {}; for (const [n, c] of Object.entries(bagsNow[k])) { const d = c - ((this.publicBags[k] || {})[n] || 0); if (d > 0) appeared[k][n] = d; } }
    for (const k of ["you", "cpu"]) {
      const me = this.v[k], o = other(k);
      // 自分のサイド: 取った物は手札に入る（名前が分かる）。見えない出入り・増えたら失効
      const prNow = S[k].prizes;
      if (me.prizeKnown) {
        const left = me.prizeRefs.filter((c) => prNow.indexOf(c) < 0), gained = prNow.filter((c) => me.prizeRefs.indexOf(c) < 0);
        if (gained.length) { me.prizeKnown = null; this._inv("prizeGained"); }
        else for (const c of left) {
          const seen = S[k].hand.indexOf(c) >= 0 || pubNow.has(c);
          if (!seen || !me.prizeKnown[c.name]) { me.prizeKnown = null; this._inv("prizeLeftUnseen"); break; }
          me.prizeKnown[c.name]--;
        }
      }
      me.prizeRefs = prNow.slice();
      // 山札の上の記憶: 上から引かれた分だけ前から減る。それ以外の変化（入った、途中から抜けた、並びが変わった）は失効
      for (const owner of ["you", "cpu"]) {
        const t = me.deckTop[owner];
        if (!t) continue;
        const deck = S[owner].deck;
        let j = 0; while (j < t.length && deck.indexOf(t[j]) < 0) j++; // 前から抜けた分（引いた）
        const rest = t.slice(j);
        const ok = rest.every((c, i) => deck[deck.length - 1 - i] === c) && t.slice(0, j).every((c) => deck.indexOf(c) < 0);
        if (!ok) { me.deckTop[owner] = null; this._inv("deckTopChanged"); }
        else me.deckTop[owner] = rest.length ? rest : null;
      }
      // 相手の手札の記憶
      const handNow = S[o].hand, before = me.oppHandRefs;
      const left = before.filter((c) => handNow.indexOf(c) < 0), came = handNow.filter((c) => before.indexOf(c) < 0);
      let lost = false;
      const app = { ...appeared[o] };
      for (const c of left) {
        let nm = pubNow.has(c) ? c.name : null;
        if (nm == null && app[c.name] > 0) { app[c.name]--; nm = c.name; } // 同じ時に同じ名前が公開の場所へ現れた
        if (nm == null) { lost = true; break; } // 見えない場所へ出た: どれが出たか分からない
        if (me.oppKnown[nm] > 0) me.oppKnown[nm]--; // 同じ名前のどれが出たかは分からないので、確実な分を1つ減らす
      }
      if (lost) { if (Object.keys(me.oppKnown).some((n) => me.oppKnown[n] > 0)) this._inv("oppHandToHidden"); me.oppKnown = {}; }
      // 前の出入りで入った物は1回分だけ古くする（今回の出入りの分は、次の1回まで公開の行と突き合わせられる）
      for (const x of me.recentCame) x.ttl--;
      me.recentCame = me.recentCame.filter((x) => x.ttl > 0 && handNow.indexOf(x.ref) >= 0);
      for (const c of came) {
        let known = this.publicRefs.has(c); // 公開の場所から手札へ戻った
        if (!known) { const i = me.pendingReveal.findIndex((x) => x.name === c.name); if (i >= 0) { me.pendingReveal.splice(i, 1); known = true; } }
        if (known) me.oppKnown[c.name] = (me.oppKnown[c.name] || 0) + 1;
        else me.recentCame.push({ ref: c, ttl: 2 });
      }
      me.oppHandRefs = handNow.slice();
      // 公開の記憶は、公開の直後の出入り（公開 → 手札に加える）でだけ使う。自分のカードの公開や、加えられなかった分を
      // 残すと、後で相手が同じ名前のカードを引いたときに「見た」と誤って覚える（B7 で見つけて直した）
      for (const x of me.pendingReveal) x.ttl--;
      me.pendingReveal = me.pendingReveal.filter((x) => x.ttl > 0);
      // 相手のデッキに少なくともある枚数: 同時に見えている枚数（公開の場所 + 確実な手札）の最大
      const seen = bag(publicCards(S, o).map((c) => c.name));
      for (const [n, c] of Object.entries(me.oppKnown)) seen[n] = (seen[n] || 0) + c;
      for (const [n, c] of Object.entries(seen)) if (c > (me.oppSeenMin[n] || 0)) me.oppSeenMin[n] = c;
    }
    this.publicRefs = pubNow;
    this.publicBags = bagsNow;
  }
  /** 山札（deckOwner の）がシャッフルされた: 並びの記憶を消す */
  onShuffle(win, arr) {
    const S = win.S;
    if (!Tracker.ready(S)) return;
    this._ensure(win);
    for (const owner of ["you", "cpu"]) {
      if (arr !== S[owner].deck) continue;
      this.stats.shuffles++;
      for (const k of ["you", "cpu"]) if (this.v[k].deckTop[owner]) { this.v[k].deckTop[owner] = null; this._inv("shuffle"); }
    }
  }
  /** viewer が自分の山札全体を見た（サーチ）。デッキリストと見えている所との差で、サイドの中身が決まる */
  onSearch(win, viewer) {
    const S = win.S;
    if (!Tracker.ready(S)) return;
    this.update(win);
    this.stats.searches++;
    const pool = this.selfPool(S, viewer);
    for (const c of S[viewer].deck) pool[c.name] = (pool[c.name] || 0) - 1;
    const me = this.v[viewer];
    const prize = {};
    let bad = false;
    for (const [n, c] of Object.entries(pool)) { if (c < 0) bad = true; if (c > 0) prize[n] = c; }
    const total = Object.values(prize).reduce((a, b) => a + b, 0);
    // デッキリストと見えている所が食い違う（効果で相手のカードが混ざったなど）ときは、確定させない
    if (bad || total !== S[viewer].prizes.length) {
      me.prizeKnown = null; this._inv("searchMismatch");
      if (process.env.B6_DEBUG) console.error("searchMismatch", viewer, JSON.stringify(Object.fromEntries(Object.entries(pool).filter(([, c]) => c !== 0))), "prizes", S[viewer].prizes.map((c) => c.name).join(","));
      return;
    }
    me.prizeKnown = prize;
    me.prizeRefs = S[viewer].prizes.slice();
  }
  /** viewer が deckOwner の山札の上の cards を見た（cards は上から順） */
  onLookTop(win, viewer, deckOwner, cards) {
    const S = win.S;
    if (!Tracker.ready(S)) return;
    this.update(win);
    this.stats.lookTops++;
    this.v[viewer].deckTop[deckOwner] = cards.slice();
  }
  /** 公開ログの1行（公開された名前と、マリガンの手札の公開を拾う） */
  onPublicLog(win, text) {
    const S = win.S;
    if (!Tracker.ready(S)) return;
    this._ensure(win);
    const m = /^準備 マリガン（(自分|相手)）：手札を公開する：(.+)$/.exec(text);
    if (m) {
      const owner = m[1] === "自分" ? "you" : "cpu", names = m[2].split("、");
      const viewer = other(owner), me = this.v[viewer];
      me.oppRevealed.push({ turn: S.turn, names: sortCards(win, names) });
      const b = bag(names);
      for (const [n, c] of Object.entries(b)) if (c > (me.oppSeenMin[n] || 0)) me.oppSeenMin[n] = c;
      return;
    }
    // 山札の上から見て公開して手札に加える行（lookAtDeck の reveal）。エンジンはカードを手札に移して山札を切った後で
    // この行を出すので、持ち主の手札に直前に入ったカードと突き合わせる。行の頭で持ち主が分かる
    const lt = /^(自分|相手) 山札の上から \d+ 枚を見て \d+ 枚を手札に加えた：(.+)$/.exec(text);
    if (lt) {
      this.update(win); // 手札に入ったところまでを先に取り込む
      const owner = lt[1] === "自分" ? "you" : "cpu", me = this.v[other(owner)];
      for (const name of lt[2].split("・")) {
        const i = me.recentCame.findIndex((x) => x.ref.name === name);
        if (i >= 0) { me.recentCame.splice(i, 1); me.oppKnown[name] = (me.oppKnown[name] || 0) + 1; }
      }
      return;
    }
    // 公開の行（カタログの revealCards）。この行の後でカードが手札に入る。持ち主は行に無いので両側に置き、すぐ失効させる
    const r = /(?:^|：)([^：]+) を公開した$/.exec(text);
    if (r) for (const k of ["you", "cpu"]) this.v[k].pendingReveal.push(...r[1].split("・").map((name) => ({ name, ttl: 3 })));
  }
  /** 自分のデッキリスト − 自分に見えている所（手札・公開の場所）= 山札とサイドにある物 */
  selfPool(S, k) {
    const pool = {};
    for (const c of this.deckLists[k]) pool[c.name] = (pool[c.name] || 0) + (c.count || 1);
    for (const c of S[k].hand) pool[c.name] = (pool[c.name] || 0) - 1;
    for (const c of publicCards(S, k)) pool[c.name] = (pool[c.name] || 0) - 1;
    return pool;
  }
  /** viewer から見たトラッカーの項目（出所つき） */
  view(win, viewer) {
    const S = win.S;
    this._ensure(win);
    const me = this.v[viewer], o = other(viewer);
    const pool = this.selfPool(S, viewer);
    const deckCount = S[viewer].deck.length, prizeCount = S[viewer].prizes.length;
    // 効果や行動の途中では、カードが一時的にどの場所にも無いことがある（にげる先を出す前の支払い、置き換える前のスタジアムなど）。
    // その枚数（transit）は、公開の枚数（山札・サイド）との差で分かる。そのときは確定と言わず、その枚数ぶん広げた下限・上限にする
    const poolTotal = Object.values(pool).reduce((a, c) => a + Math.max(0, c), 0);
    const transit = Math.max(0, poolTotal - deckCount - prizeCount);
    let selfDeck;
    if (me.prizeKnown) {
      const x = {};
      for (const [n, c] of Object.entries(pool)) { const v = c - (me.prizeKnown[n] || 0); if (v > 0) x[n] = v; }
      selfDeck = transit === 0
        ? { source: "derived", cards: bagList(x).map((e) => ({ name: e.name, min: e.count, max: e.count })) }
        : { source: "bound", transit, cards: bagList(x).map((e) => ({ name: e.name, min: Math.max(0, e.count - transit), max: Math.min(e.count, deckCount) })) };
    } else {
      selfDeck = { source: "bound", transit, cards: Object.keys(pool).sort().filter((n) => pool[n] > 0).map((n) => ({ name: n, min: Math.max(0, pool[n] - prizeCount - transit), max: Math.min(pool[n], deckCount) })) };
    }
    const top = me.deckTop;
    return {
      selfDeck,
      selfPrizes: me.prizeKnown ? { source: "derived", cards: bagList(me.prizeKnown) } : null,
      deckTop: {
        self: top[viewer] ? { source: "past", names: top[viewer].map((c) => c.name) } : null,
        opp: top[o] ? { source: "past", names: top[o].map((c) => c.name) } : null,
      },
      oppSeenMin: { source: "bound", cards: bagList(me.oppSeenMin) },
      oppKnownHand: { source: "past", cards: bagList(me.oppKnown) },
      oppRevealedHands: me.oppRevealed.map((x) => ({ source: "past", turnAgo: S.turn - x.turn, names: x.names })),
      lastAttacks: lastAttacks(S, viewer),
    };
  }
}

function lastAttacks(S, viewer) {
  const out = { self: null, opp: null };
  const mh = S.moveHistory || [];
  for (let i = mh.length - 1; i >= 0 && (!out.self || !out.opp); i--) {
    const m = mh[i];
    if (m.type !== "attack" || m.matchId !== S.matchId) continue;
    const who = m.player === viewer ? "self" : "opp";
    if (!out[who]) out[who] = { source: "past", turnAgo: S.turn - m.turn, pokemon: m.cardName || null, attack: m.attackName || null };
  }
  return out;
}

/**
 * エンジンの窓にトラッカーをつなぐ（読むだけ。並べ替え・ログはそのまま元の関数がする）。
 * 返り値の trackSeen(rec) を、判断の点（__decisionTap）の最初に呼ぶ: サーチで山札全体を見た・山札の上を見た事実を入れる。
 * 外に出さない判断（候補0件・1通り、見るだけで選べる物が無い）でも呼ぶ。
 */
export function attachTracker(win, tracker, { onShuffle = null } = {}) {
  const sh = win.shuffle;
  if (typeof sh === "function") win.shuffle = function (arr) {
    if (onShuffle) onShuffle(arr);
    tracker.update(win); // シャッフルの前までの出入りを入れてから
    const r = sh.apply(this, arguments);
    tracker.onShuffle(win, arr);
    return r;
  };
  const al = win.addLog;
  if (typeof al === "function") win.addLog = function (kind, text) {
    const r = al.apply(this, arguments);
    const L = win.logLines, last = L && L[L.length - 1];
    if (last && last.visibility === "public") tracker.onPublicLog(win, String(text));
    tracker.update(win);
    return r;
  };
  return function trackSeen(rec) {
    const S = win.S;
    if (!Tracker.ready(S)) return;
    if (rec.kind === "search") {
      const viewer = (rec.ctx && rec.ctx.actorKey) || rec.actor;
      const vals = rec.spec ? rec.spec.candidates.map((c) => c.value) : [];
      if (viewer && vals.every((v) => S[viewer].deck.indexOf(v) >= 0)) tracker.onSearch(win, viewer);
    } else if (rec.kind === "lookTop" && rec.spec) {
      const vals = rec.spec.candidates.map((c) => c.value);
      const owner = ["you", "cpu"].find((k) => vals.length && vals.every((v) => S[k].deck.indexOf(v) >= 0));
      if (owner) tracker.onLookTop(win, rec.actor, owner, vals.slice().reverse()); // 候補は山札の並び（末尾が上）。上から順にする
    }
    tracker.update(win);
  };
}

// ---------- 観測 ----------

function pokeObs(win, S, p, hidden) {
  if (!p) return null;
  if (hidden) return { hidden: true };
  const reductions = (p.__damageReductions || []).map((r) => ({ source: r.source || null, amount: r.amount ?? null, duration: r.duration || null, setOwnTurn: r.ownAtSet ?? null, setOppTurn: r.oppAtSet ?? null }));
  return {
    name: p.name, def: defId(win, p.name), hp: p.hp, maxHp: p.maxhp, damage: p.dmg || 0,
    conditions: (p.conditions || []).slice().sort(),
    energies: (p.energies || []).map((e) => ({ name: e.name, type: e.type || null })),
    tool: p.tool ? p.tool.name : null,
    evolvedFrom: (p.evo || []).map((n) => (typeof n === "string" ? n : n && n.name)),
    enteredTurnAgo: p.enteredTurn != null ? S.turn - p.enteredTurn : null,
    abilityUsed: !!p.abilityUsed,
    attackBanned: !!p.atkBanned, attackBannedNext: !!p.atkBannedNext,
    noRetreat: !!p.noRetreat, noRetreatNext: !!p.noRetreatNext, noRetreatSource: p.noRetreatSource || null,
    damageReductions: reductions,
  };
}
function sideObs(win, S, k, viewer) {
  const sd = S[k], self = k === viewer, hidden = !self && !S.setupComplete;
  const o = {
    handCount: sd.hand.length, deckCount: sd.deck.length, prizeCount: sd.prizes.length,
    field: { active: pokeObs(win, S, sd.active, hidden), bench: (sd.bench || []).map((p) => pokeObs(win, S, p, hidden)) },
    trash: (sd.trash || []).map((c) => c.name),
    turnUsage: {
      supporterUsed: !!sd.supporterUsed, energyAttached: !!sd.attachedTurn, stadiumUsed: !!sd.stadiumUsed, ownTurns: sd.ownTurns ?? null,
      abilitiesUsedAt: plain(sd.__abilityNameUsed) || {}, handAbilitiesUsedAt: plain(sd.__habUsed) || {}, grantedActionsUsedAt: plain(sd.__grantedActionUsed) || {},
      oncePerGame: plain(sd.usedOncePerGame) || null,
    },
    events: {
      supportersPlayed: plain(sd.supportersPlayed) || null, koList: plain(sd.koNames) || null,
      koDuringOpponentTurnAtOwnTurns: sd.koDuringOpponentTurnAtOwnTurns ?? null,
      koByAttackDamageDuringOpponentTurnAtOwnTurns: sd.koByAttackDamageDuringOpponentTurnAtOwnTurns ?? null,
    },
  };
  if (self) o.hand = sortCards(win, sd.hand.map((c) => c.name));
  return o;
}

/**
 * viewer から見た観測。decision は判断の文脈（kind, subtype, source, effectContext, selectionConstraints, selectedSoFar, repeatIndex）。
 * mode: observationMode（"opponentUnknown" が既定。"opponentKnown" なら相手のデッキリストを入れる）
 */
export function buildObservation(win, viewer, tracker, decision = null, { mode = "opponentUnknown", oppDeckList = null } = {}) {
  const S = win.S;
  if (tracker) tracker.update(win);
  const o = other(viewer);
  const turnPlayer = S.phase === "自分の番" ? "you" : S.phase === "相手の番" ? "cpu" : null;
  const ta = S.turnActions || {};
  const obs = {
    schema: OBS_SCHEMA,
    mode,
    global: {
      turn: S.turn, isMyTurn: turnPlayer ? turnPlayer === viewer : null, iAmFirst: S.firstPlayer ? S.firstPlayer === viewer : null,
      setupComplete: !!S.setupComplete, matchPhase: S.matchPhase || null,
      firstTurnAttackBan: S.attackBanFor ? (S.attackBanFor === viewer ? "self" : "opp") : null,
      stadium: S.stadium ? { name: S.stadium, partner: S.stadiumPartner || null, owner: S.stadiumOwner ? (S.stadiumOwner === viewer ? "self" : "opp") : null } : null,
      turnFlags: { attacked: !!ta.attacked, drawn: !!ta.drawn, retreated: !!ta.retreated, otsukaiUsed: !!S.otsukaiUsed },
      itemBan: S.catalogItemBan ? { side: S.catalogItemBan.side === viewer ? "self" : "opp", stage: S.catalogItemBan.stage ?? null } : null,
      damageMods: (S.__damageMods || []).map((m) => ({ owner: m.ownerKey === viewer ? "self" : "opp", source: m.source || null, setOwnTurn: m.ownAtSet ?? null, filter: plain(m.filter), value: plain(m.value) })),
      mulligans: S.setup ? { self: S.setup[viewer === "you" ? "mulliganYou" : "mulliganCpu"] || 0, opp: S.setup[viewer === "you" ? "mulliganCpu" : "mulliganYou"] || 0,
        selfExtra: S.setup[viewer === "you" ? "extraYou" : "extraCpu"] || 0, oppExtra: S.setup[viewer === "you" ? "extraCpu" : "extraYou"] || 0 } : null,
    },
    self: sideObs(win, S, viewer, viewer),
    opp: sideObs(win, S, o, viewer),
    history: (S.moveHistory || []).filter((m) => m.matchId === S.matchId).slice(-12).map((m) => ({
      turnAgo: S.turn - m.turn, who: m.player === viewer ? "self" : "opp", type: m.type, card: m.cardName || null, attack: m.attackName || null,
      target: m.target ? { zone: m.target.zone || null, idx: m.target.idx ?? null, side: m.target.side ? (m.target.side === viewer ? "self" : "opp") : null } : null,
    })),
    tracker: tracker ? tracker.view(win, viewer) : null,
    decision: decision ? {
      kind: decision.kind, subtype: decision.subtype || null, source: plain(decision.source) || null, effectContext: plain(decision.effectContext) || null,
      selectionConstraints: plain(decision.selectionConstraints) || null, selectedSoFar: (decision.selectedSoFar || []).slice(), repeatIndex: decision.repeatIndex ?? null,
    } : null,
  };
  if (mode === "opponentKnown" && oppDeckList) obs.opponentDeckList = { source: "matchupKnown", cards: oppDeckList.map((c) => ({ name: c.name, count: c.count || 1 })).sort((a, b) => (a.name < b.name ? -1 : 1)) };
  return obs;
}

/** 観測の中の項目の場所の一覧（ALLOWLIST と突き合わせる試験用） */
export function observationKeys(obs) {
  const keys = new Set();
  for (const k of Object.keys(obs.global)) keys.add("global." + k);
  for (const s of ["self", "opp"]) for (const k of Object.keys(obs[s])) {
    if (k === "field") keys.add(s + ".field"); else keys.add(s + "." + k);
  }
  if (obs.history) keys.add("history");
  if (obs.tracker) for (const k of Object.keys(obs.tracker)) {
    if (k === "selfDeck" || k === "selfPrizes" || k === "deckTop" || k === "oppSeenMin" || k === "oppKnownHand" || k === "oppRevealedHands" || k === "lastAttacks") keys.add("tracker." + k);
  }
  if (obs.decision) keys.add("decision");
  if (obs.opponentDeckList) keys.add("opponentDeckList");
  return [...keys].sort();
}
