// 画面なしでエンジン（index.html の本体スクリプトと js/*.js）を動かすための実行環境。
// 設計: docs/selfplay-cli-design-2026-12-13.md 第3.1・8.1・15.1節
//
// - ソースの読み込みと構文解析は1回だけ（loadSources）。
// - 1試合ごとに新しい vm の実行環境を作る（createEngine）。試合をまたいで
//   グローバル変数が残らないようにするため。
// - js/config.js と js/cloud-sync.js は読み込まない（接続情報とクラウド通信に触れない）。
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

export const ENGINE_FILES = ["js/catalog-snapshot.js", "js/catalog-engine.js", "js/cpu-lookahead.js", "js/cpu-policy.js"];

export function repoRoot() {
  return path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
}

export function sha256(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** ソースを読み、構文解析済みの vm.Script を返す。 */
export function loadSources(root = repoRoot()) {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  // 本体スクリプト（src なしの <script>）だけを取り出す
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  if (!inline.length) throw new Error("index.html から本体スクリプトを取り出せなかった");
  const sources = inline.map((code, i) => ({ filename: `index.html#script${i}`, code }));
  for (const f of ENGINE_FILES) sources.push({ filename: f, code: fs.readFileSync(path.join(root, f), "utf8") });
  const scripts = sources.map((s) => new vm.Script(s.code, { filename: s.filename }));
  const snapshot = sources.find((s) => s.filename === "js/catalog-snapshot.js").code;
  const m = snapshot.match(/catalog_hash:\s*([0-9a-f]{64})/);
  const c = snapshot.match(/content_hash:\s*([0-9a-f]{64})/);
  return {
    root,
    scripts,
    catalogHash: m ? m[1] : null,
    contentHash: c ? c[1] : null,
    sourceHash: sha256(sources.map((s) => s.filename + "\n" + s.code).join("\n")),
  };
}

/** 記録のカード中身のハッシュ。CLI 1.10.0 以前の記録には無い。後から推定はせず「不明」とする。 */
export const CONTENT_HASH_UNKNOWN = "中身ハッシュ不明";
export function contentHashOf(meta, length = 64) {
  return meta && meta.contentHash ? meta.contentHash.slice(0, length) : CONTENT_HASH_UNKNOWN;
}

/** エンジンのコミットと、作業ツリーに未コミットの変更があるか。 */
export function gitInfo(root = repoRoot()) {
  try {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "index.html", "js", "tools/selfplay"], {
      cwd: root,
      encoding: "utf8",
    }).trim().length > 0;
    return { commit, dirty };
  } catch {
    return { commit: null, dirty: null };
  }
}

// エンジンの通常のログ（console.log/info）は出さない。警告とエラーはそのまま出す
const QUIET_CONSOLE = { log() {}, info() {}, debug() {}, warn: (...a) => console.warn(...a), error: (...a) => console.error(...a) };

// 何を呼んでも何も起きないダミーの画面部品
function dummy() {
  return new Proxy(function () {}, {
    get: (t, k) =>
      k === "then" ? undefined
      : k === Symbol.toPrimitive ? () => ""
      : k === "length" ? 0
      : k === Symbol.iterator ? function* () {}
      : dummy(),
    apply: () => dummy(),
    set: () => true,
    construct: () => dummy(),
  });
}

/**
 * 新しい実行環境を作り、エンジンを読み込む。
 * 返り値:
 *   win   … 実行環境のグローバル（エンジンの関数・変数にアクセスできる）
 *   ctrl  … タイマーのキューと、Date.now / Math.random の差し替え
 */
export function createEngine(loaded) {
  const ctrl = {
    queue: [],
    timerCalls: 0,
    now: () => 0,       // newGame のシードを決めるために差し替える（第15.2節）
    random: () => 0,
  };
  const store = {};
  const ctxMath = Object.create(Math);
  ctxMath.random = () => ctrl.random();
  class CtxDate extends Date {
    static now() { return ctrl.now(); }
  }
  const win = {
    setTimeout: (f) => { ctrl.queue.push(f); return ctrl.queue.length; },
    clearTimeout: () => {},
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    console: QUIET_CONSOLE, Math: ctxMath, JSON, Date: CtxDate, Promise, URLSearchParams,
    localStorage: {
      getItem: (k) => store[k] ?? null,
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    },
    location: { hash: "", search: "", pathname: "/", origin: "http://selfplay", href: "http://selfplay/" },
    history: { replaceState() {} },
    navigator: dummy(),
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    addEventListener() {}, removeEventListener() {},
    getComputedStyle: () => dummy(),
    innerWidth: 1200, innerHeight: 800,
    performance: { now: () => 0 },
    crypto: globalThis.crypto, TextEncoder, unescape, encodeURIComponent,
    alert() {}, confirm: () => true, scrollTo() {}, scrollBy() {}, open() {}, print() {},
    getSelection: () => dummy(), dispatchEvent() {},
    CustomEvent: function () {}, Event: function () {},
    MutationObserver: function () { return { observe() {}, disconnect() {} }; },
    ResizeObserver: function () { return { observe() {}, disconnect() {} }; },
    IntersectionObserver: function () { return { observe() {}, disconnect() {} }; },
    Image: function () { return dummy(); },
    fetch: () => new Promise(() => {}),
    devicePixelRatio: 1,
    screen: { width: 1200, height: 800 },
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  win.document = new Proxy({}, { get: (t, k) => (k === "readyState" ? "complete" : dummy()) });
  vm.createContext(win);
  for (const s of loaded.scripts) s.runInContext(win);
  return { win, ctrl };
}

/** 実行環境の中で JavaScript を実行する（CLI側の補助関数を定義するため）。 */
export function runIn(win, code, filename = "selfplay-host.js") {
  return vm.runInContext(code, win, { filename });
}
