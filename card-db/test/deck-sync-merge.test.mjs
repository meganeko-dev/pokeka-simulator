import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

/* js/cloud-sync.js のデッキ同期マージ（純関数）を、DOM と Supabase を
 * ダミーに差し替えた vm の中で読み込んで確かめる。 */
function loadDeckSync() {
  const src = fs.readFileSync(new URL("../../js/cloud-sync.js", import.meta.url), "utf8");
  // 何を呼ばれても何かを返すダミー（DOM 要素・クライアントの代用）
  const dummy = () => new Proxy(function () {}, {
    get: (t, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : dummy()),
    apply: () => dummy(),
    set: () => true,
  });
  const client = {
    auth: {
      getSession: () => new Promise(() => {}),        // 解決しない: 同期は走らせない
      onAuthStateChange: () => {},
    },
    from: () => dummy(),
  };
  const window = {
    POKEKA_SUPABASE: { url: "https://example.invalid", anonKey: "test" },
    supabase: { createClient: () => client },
    location: { hash: "", search: "", pathname: "/", origin: "https://example.invalid" },
    history: { replaceState() {} },
    store: { decks: [], practice: {} },
    // 本体（index.html）の旧名→公式名の対応と同じもの
    normalizeCardName: (n) => ({ "スイッチ": "ポケモンいれかえ", "グレートキャッチャーネット": "大漁ネット" })[n] || n,
    kindOfName: () => "trainer",
  };
  const document = new Proxy({}, { get: () => dummy() });
  const ctx = { window, document, navigator: dummy(), setTimeout, clearTimeout, console, URLSearchParams };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  assert.ok(window.__deckSync, "__deckSync が公開されていない");
  const s = window.__deckSync;
  const own = (x) => JSON.parse(JSON.stringify(x));   // vm 側の配列をこの realm の値に直す
  return { stableStringify: s.stableStringify, mergeDecks: (...a) => own(s.mergeDecks(...a)) };
}

const sync = loadDeckSync();
// アプリ側のカードは {name,count,kind}、jsonb から戻るカードは {kind,name,count} の順
const appCards = [{ name: "ドラメシヤ", count: 4, kind: "pokemon" }, { name: "基本超エネルギー", count: 8, kind: "energy" }];
const dbCards = appCards.map((c) => ({ kind: c.kind, name: c.name, count: c.count }));
const v1App = { ver: 1, memo: "採用リストとして登録", createdAt: "2026-12-01", cards: appCards };
const v1Db = { ver: 1, memo: "採用リストとして登録", createdAt: "2026-12-01", cards: dbCards };

test("stableStringify はオブジェクトのキー順に依存しない", () => {
  assert.equal(sync.stableStringify(appCards), sync.stableStringify(dbCards));
  assert.notEqual(sync.stableStringify(appCards), sync.stableStringify([...appCards].reverse()));
});

test("キー順だけ違う同じバージョンは競合扱いにせず、アップロードもしない", () => {
  const local = [{ id: "dragapult", name: "ドラパルトex", versions: [v1App], updatedAt: "2026-12-12T04:00:00.000Z" }];
  const rows = [{ deck_id: "dragapult", deleted: false, updated_at: "2026-12-12T04:42:36.121Z",
    payload: { deck: { id: "dragapult", name: "ドラパルトex", versions: [v1Db] }, practice: null } }];
  const r = sync.mergeDecks(local, {}, rows);
  assert.equal(r.decks[0].versions.length, 1);
  assert.ok(!/退避/.test(r.decks[0].versions[0].memo));
  assert.equal(r.uploads.length, 0);
});

test("以前の不具合で増えた同内容の退避バージョンは、次の同期でまとめられる", () => {
  const dup = { ...v1Db, ver: 2, memo: "採用リストとして登録（同期競合で退避）" };
  const local = [{ id: "dragapult", name: "ドラパルトex", versions: [v1App] }];
  const rows = [{ deck_id: "dragapult", deleted: false, updated_at: "2026-12-12T04:42:36.121Z",
    payload: { deck: { id: "dragapult", name: "ドラパルトex", versions: [v1Db, dup] }, practice: null } }];
  const r = sync.mergeDecks(local, {}, rows);
  assert.deepEqual(r.decks[0].versions.map((v) => v.ver), [1]);
  assert.equal(r.uploads.length, 1);
  assert.equal(r.uploads[0].payload.deck.versions.length, 1);
});

test("同じ ver 番号で本当に内容が違う場合は、従来どおり新しい側を残し他方を退避する", () => {
  const otherCards = [{ name: "ドラメシヤ", count: 3, kind: "pokemon" }];
  const local = [{ id: "d", name: "x", versions: [v1App, { ver: 2, memo: "ver.2 として保存", createdAt: "2026-12-12", cards: otherCards }],
    updatedAt: "2026-12-12T10:00:00.000Z" }];
  const rows = [{ deck_id: "d", deleted: false, updated_at: "2026-12-12T04:00:00.000Z",
    payload: { deck: { id: "d", name: "x", versions: [v1Db, { ver: 2, memo: "ver.2 として保存", createdAt: "2026-12-11", cards: dbCards }] }, practice: null } }];
  const r = sync.mergeDecks(local, {}, rows);
  const vers = r.decks[0].versions;
  assert.deepEqual(vers.map((v) => v.ver), [1, 2, 3]);
  assert.equal(vers[1].createdAt, "2026-12-12");        // 新しいローカル側が ver.2
  assert.match(vers[2].memo, /同期競合で退避/);           // クラウド側は末尾へ
  assert.equal(r.uploads.length, 1);
});

test("クラウドに旧カード名が残っていても、端末側の公式名と同じバージョンなら競合にせず、公式名で送り直す", () => {
  const oldCards = [{ kind: "pokemon", name: "ナミイルカ", count: 4 }, { kind: "trainer", name: "グレートキャッチャーネット", count: 1 }];
  const newCards = [{ name: "ナミイルカ", count: 4, kind: "pokemon" }, { name: "大漁ネット", count: 1, kind: "trainer" }];
  const v2 = (cards, extra = {}) => ({ ver: 2, memo: "ver.2 として保存", createdAt: "2026-12-11", cards, ...extra });
  const local = [{ id: "palafin", name: "イルカマンex", versions: [v2(newCards)] }];
  const rows = [{ deck_id: "palafin", deleted: false, updated_at: "2026-12-12T04:42:36.121Z",
    payload: { deck: { id: "palafin", name: "イルカマンex", versions: [v2(oldCards),
      v2(newCards, { ver: 6, memo: "ver.2 として保存（同期競合で退避）" })] }, practice: null } }];
  const r = sync.mergeDecks(local, {}, rows);
  assert.deepEqual(r.decks[0].versions.map((v) => v.ver), [2]);            // 退避分 ver.6 はまとまる
  assert.deepEqual(r.decks[0].versions[0].cards.map((c) => c.name), ["ナミイルカ", "大漁ネット"]);
  assert.equal(r.uploads.length, 1);                                       // クラウドを公式名に更新
  assert.deepEqual(r.uploads[0].payload.deck.versions[0].cards.map((c) => c.name), ["ナミイルカ", "大漁ネット"]);
});

test("旧名と公式名が同じバージョンに並んでいれば合算する", () => {
  const rows = [{ deck_id: "d", deleted: false, updated_at: "2026-12-12T00:00:00.000Z",
    payload: { deck: { id: "d", name: "x", versions: [{ ver: 1, memo: "m", createdAt: "2026-12-01",
      cards: [{ name: "スイッチ", count: 2 }, { name: "ポケモンいれかえ", count: 1, kind: "trainer" }] }] }, practice: null } }];
  const r = sync.mergeDecks([], {}, rows);
  assert.deepEqual(r.decks[0].versions[0].cards, [{ name: "ポケモンいれかえ", count: 3, kind: "trainer" }]);
});
