// 相手の手札の「出所」の確かめ（WP-2 準備。B7 の不具合1の再発を見つけるため）。
//
// トラッカーの照合（observation-pairs.mjs の checkTracker）は、これまで「既知の相手の手札は、本当の手札にある」ことだけを
// 確かめていた。B7 の不具合1（公開された名前の記憶が失効せず、相手が後で見えないまま引いた同じ名前のカードを既知と数えた）は、
// 本当の手札にその名前があるので、この確かめを通ってしまう。
//
// ここでは、トラッカーとは別の作り方で「公開の記録から説明できる手札」を数える。
// - カードを物（オブジェクト）として追う。名前の数ではなく、どの1枚が手札に入ったかを見る。
// - 手札に入った1枚が説明できるのは、次のどちらかのときだけ。
//   (a) 直前まで公開の場所（バトル場・ベンチ・ついているカード・トラッシュ）にあった物
//   (b) 同じ行動（applyMove の1回）の中の公開のログの行に、その名前が書かれている
//       （行の中の名前の出現回数まで。その行動の中で手札に入った物にだけ当てる）
// - 説明できた物は、手札にある間は説明できたまま。手札から出たら外す。
// (b) は甘めに数える（公開の行に名前があれば足りる）。そのため見落としはありうるが、正しいトラッカーを誤って咎めることはない。
// 本当の盤面（手札の物）を読むのは、この確かめのためだけ。観測には入れない。

const other = (k) => (k === "you" ? "cpu" : "you");

function countOf(text, name) {
  if (!name) return 0;
  let n = 0, i = 0;
  while ((i = text.indexOf(name, i)) >= 0) { n++; i += name.length; }
  return n;
}

export class HandProvenance {
  constructor(win) {
    this.win = win;
    this.depth = 0;
    this.paused = false;
    this.matchId = null;
    this.stats = { arrivals: 0, explainedPublic: 0, explainedLine: 0, unexplained: 0 };
    this._reset();
  }
  _reset() {
    this.prevHand = { you: [], cpu: [] };
    this.explained = { you: new Set(), cpu: new Set() };
    this.pending = { you: [], cpu: [] };
    this.actionText = "";
    this.used = {};
    this.pub = new Set();
  }
  /** 公開の場所にある物（ポケモンとそれについている物は、名前を持つ物をたどって集める） */
  _publicSet(S) {
    const out = new Set();
    const walk = (x, d) => {
      if (!x || typeof x !== "object" || d > 3) return;
      if (Array.isArray(x)) { for (const y of x) walk(y, d + 1); return; }
      if (typeof x.name === "string") out.add(x);
      for (const v of Object.values(x)) if (v && typeof v === "object") walk(v, d + 1);
    };
    for (const k of ["you", "cpu"]) {
      const sd = S[k];
      walk(sd.active, 0);
      for (const p of sd.bench || []) walk(p, 0);
      for (const c of sd.trash || []) out.add(c);
      for (const c of sd.lostZone || []) out.add(c);
    }
    return out;
  }
  _avail(name) { return countOf(this.actionText, name) - (this.used[name] || 0); }
  /** 今の手札と前の手札を比べて、入った物・出た物を取り込む */
  sync() {
    const S = this.win.S;
    if (this.paused || !S || !S.you || !S.cpu || S.matchId === "lookahead") return;
    if (S.matchId !== this.matchId) { this.matchId = S.matchId; this._reset(); }
    for (const k of ["you", "cpu"]) {
      const hand = S[k].hand || [], prev = this.prevHand[k];
      const now = new Set(hand), was = new Set(prev);
      for (const c of prev) if (!now.has(c)) { this.explained[k].delete(c); }
      this.pending[k] = this.pending[k].filter((c) => now.has(c));
      for (const c of hand) {
        if (was.has(c)) continue;
        this.stats.arrivals++;
        if (this.pub.has(c)) { this.explained[k].add(c); this.stats.explainedPublic++; }
        else if (this._avail(c.name) > 0) { this.used[c.name] = (this.used[c.name] || 0) + 1; this.explained[k].add(c); this.stats.explainedLine++; }
        else this.pending[k].push(c);
      }
      this.prevHand[k] = hand.slice();
    }
    this.pub = this._publicSet(S);
  }
  /** 公開のログの1行。同じ行動の中で手札に入って、まだ説明できていない物に当てる */
  onPublicLine(text) {
    const S = this.win.S;
    if (this.paused || !S || S.matchId === "lookahead") return;
    this.sync();
    this.actionText += "\n" + text;
    for (const k of ["you", "cpu"]) {
      this.pending[k] = this.pending[k].filter((c) => {
        if (this._avail(c.name) > 0) { this.used[c.name] = (this.used[c.name] || 0) + 1; this.explained[k].add(c); this.stats.explainedLine++; return false; }
        return true;
      });
    }
  }
  /** 行動の切れ目。まだ説明できていない物は、説明できないまま確定する */
  boundary() {
    this.sync();
    for (const k of ["you", "cpu"]) { this.stats.unexplained += this.pending[k].length; this.pending[k] = []; }
    this.actionText = "";
    this.used = {};
  }
  /** エンジンにつなぐ（applyMove の1回を行動とし、公開のログの行を拾う）。つないだ自分を返す */
  attach() {
    const win = this.win, me = this;
    const am = win.applyMove;
    if (typeof am === "function") win.applyMove = function (st) {
      const real = st === win.S;
      if (real && me.depth++ === 0) me.boundary();
      try { return am.apply(this, arguments); }
      finally { if (real && --me.depth === 0) me.boundary(); }
    };
    const al = win.addLog;
    if (typeof al === "function") win.addLog = function () {
      const r = al.apply(this, arguments);
      const L = win.logLines, last = L && L[L.length - 1];
      if (last && last.visibility === "public") me.onPublicLine(String(last.text != null ? last.text : arguments[1]));
      else me.sync();
      return r;
    };
    this.sync();
    return this;
  }
  /** owner の手札のうち、相手（owner でない側）が公開の記録から知りうる物の名前ごとの枚数 */
  explainedBag(owner) {
    this.sync();
    const o = {};
    for (const c of this.win.S[owner].hand) if (this.explained[owner].has(c)) o[c.name] = (o[c.name] || 0) + 1;
    return o;
  }
}

/** トラッカーの既知の相手の手札が、公開の記録から説明できる枚数を超えていないか。矛盾の説明の列を返す */
export function checkKnownHandProvenance(tracker, win, viewer, prov) {
  const t = tracker.view(win, viewer), bad = [];
  const ex = prov.explainedBag(other(viewer));
  for (const x of t.oppKnownHand.cards) if ((ex[x.name] || 0) < x.count) bad.push(`oppKnownHand provenance ${x.name}x${x.count} > explained ${ex[x.name] || 0}`);
  return bad;
}
