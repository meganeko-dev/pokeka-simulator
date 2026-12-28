// 行列の積 Y = X·W（+ b）を WASM SIMD（f32×4）で行う小さい部品。道具（コンパイラ）を使わず、命令の並びをここで組み立てる。
// W は 16列ずつの帯（panel）に並べ直しておく: 帯 p は [nIn][16]。X は [m][nIn]、Y は [m][16×帯の数]。
// 4行 × 16列をまとめて進める。値は f32 で、足す順は入力の番号の順（mul の後に add。まとめて1回で丸める命令は使わないので、どの CPU でも同じ値）。
const I32 = 0x7f, V128 = 0x7b;
const uleb = (n) => { const o = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; o.push(b); } while (n); return o; };
const sleb = (n) => { const o = []; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { o.push(b); return o; } o.push(b | 128); } };
const vec = (a) => [...uleb(a.length), ...a.flat()];
const section = (id, body) => [id, ...uleb(body.length), ...body];

/** rows 行をまとめて進める関数の本体。引数: x, w, b, y, m, nIn, panels（番地と数。b が 0 なら偏りなし） */
function body(ROWS) {
  // 引数 0..6: x w b y m nIn panels   局所 i32: 7 xr 8 yr 9 wp 10 j 11 p 12 bp 13 xs（X の1行のバイト数） 14 ys 15 xp
  const [X, W, B, Y, M, N, P, XR, YR, WP, J, PC, BP, XS, YS, XP] = Array.from({ length: 16 }, (_, i) => i);
  const acc = (r, c) => 16 + r * 4 + c, wv = (c) => 16 + ROWS * 4 + c, sp = 16 + ROWS * 4 + 4;
  const nV = ROWS * 4 + 5, c = [];
  const get = (i) => c.push(0x20, ...uleb(i)), set = (i) => c.push(0x21, ...uleb(i)), tee = (i) => c.push(0x22, ...uleb(i));
  const k = (n) => c.push(0x41, ...sleb(n)), add = () => c.push(0x6a), mul = () => c.push(0x6c), sub = () => c.push(0x6b);
  const simd = (op, ...r) => c.push(0xfd, ...uleb(op), ...r);
  const load = (off) => simd(0, 2, ...uleb(off)), store = (off) => simd(11, 2, ...uleb(off)), splat = (off) => simd(9, 2, ...uleb(off));
  const loop = (fn) => { c.push(0x03, 0x40); fn(); c.push(0x0b); };
  get(N); k(4); mul(); set(XS); get(P); k(64); mul(); set(YS);
  get(X); set(XR); get(Y); set(YR);
  // 行の組ごと（呼ぶ側が m を ROWS の倍数にして渡す）
  loop(() => {
    get(W); set(WP); get(B); set(BP); k(0); set(PC);
    loop(() => {
      for (let q = 0; q < 4; q++) {
        // 偏りがあれば足し始めの値にする
        get(B); c.push(0x04, V128); get(BP); load(q * 16); c.push(0x05); simd(12, ...new Array(16).fill(0)); c.push(0x0b); set(acc(0, q));
        for (let r = 1; r < ROWS; r++) { get(acc(0, q)); set(acc(r, q)); }
      }
      get(XR); set(XP); get(N); set(J);
      loop(() => {
        for (let q = 0; q < 4; q++) { get(WP); load(q * 16); set(wv(q)); }
        for (let r = 0; r < ROWS; r++) {
          get(XP); for (let i = 0; i < r; i++) { get(XS); add(); } splat(0); set(sp);
          for (let q = 0; q < 4; q++) { get(acc(r, q)); get(sp); get(wv(q)); simd(230); simd(228); set(acc(r, q)); }
        }
        get(WP); k(64); add(); set(WP); get(XP); k(4); add(); set(XP);
        get(J); k(1); sub(); tee(J); c.push(0x0d, 0);
      });
      for (let r = 0; r < ROWS; r++) for (let q = 0; q < 4; q++) {
        get(YR); get(PC); k(64); mul(); add(); for (let i = 0; i < r; i++) { get(YS); add(); } get(acc(r, q)); store(q * 16);
      }
      get(BP); k(64); add(); set(BP);
      get(PC); k(1); add(); tee(PC); get(P); c.push(0x49); c.push(0x0d, 0); // i32.lt_u
    });
    get(XR); get(XS); k(ROWS); mul(); add(); set(XR); get(YR); get(YS); k(ROWS); mul(); add(); set(YR);
    get(M); k(ROWS); sub(); tee(M); c.push(0x0d, 0);
  });
  c.push(0x0b);
  const locals = [2, ...uleb(9), I32, ...uleb(nV), V128];
  const f = [...locals, ...c];
  return [...uleb(f.length), ...f];
}

export function kernelBytes() {
  const type = section(1, vec([[0x60, ...vec(new Array(7).fill([I32])), 0]]));
  const imp = section(2, vec([[3, ...[..."env"].map((x) => x.charCodeAt(0)), 1, 109, 0x02, 0x00, ...uleb(1)]]));
  const fns = section(3, vec([[0], [0]]));
  const exp = section(7, vec([[2, 103, 52, 0, 0], [2, 103, 49, 0, 1]])); // g4, g1
  const code = section(10, vec([body(4), body(1)]));
  return new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...type, ...imp, ...fns, ...exp, ...code]);
}

export const pad16 = (n) => (n + 15) & ~15;

/** 記憶の置き場と gemm。alloc で取った所は消えない（重み）。mark/reset で、1判断ごとの作業の場所を使い回す */
export function createKernel(bytes = 32 << 20) {
  const memory = new WebAssembly.Memory({ initial: bytes >> 16 });
  const { g4, g1 } = new WebAssembly.Instance(new WebAssembly.Module(kernelBytes()), { env: { m: memory } }).exports;
  const f32 = new Float32Array(memory.buffer);
  let top = 16; // 番地 0 は「偏りなし」の印に使う
  const alloc = (n) => { const p = top; top += (n + 3) & ~3; if (top > f32.length) throw new Error("WASM の記憶が足りない"); return p; };
  /** 番地は f32 の番号。W は pack した帯、b は 16 の倍数にそろえた並び（無ければ 0） */
  const gemm = (x, m, nIn, w, b, y, panels) => {
    const m4 = m & ~3;
    if (m4) g4(x * 4, w * 4, b * 4, y * 4, m4, nIn, panels);
    if (m > m4) g1((x + m4 * nIn) * 4, w * 4, b * 4, (y + m4 * panels * 16) * 4, m - m4, nIn, panels);
  };
  return { f32, alloc, gemm, mark: () => top, reset: (p) => { top = p; } };
}
