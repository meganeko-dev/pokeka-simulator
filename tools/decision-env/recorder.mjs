// 教師データの記録器（WP-2）。判断環境を教師の選択で流しながら、試合の表と判断の表を1つのシード範囲ごとの
// ファイル（シャード）に書く。形は record-format.mjs。
//
//   const w = new RecordWriter(file, header);      // 書き始める（zstd で圧縮しながら書く）
//   w.decision(d)                                    // 判断の段階1つ（試合の途中で呼ぶ）
//   w.game(row)                                      // 試合1つ（判断の後に呼ぶ。gameIx と判断の行の範囲を足す）
//   await w.close(extra)                             // 終わりの行を書いて閉じる
//   for await (const r of readShard(file)) …         // 読む（行ごと。判断は元の値に戻す）
//   readShardSync(file)                              // 小さいファイルを一度に読む（試験用）
import fs from "node:fs";
import zlib from "node:zlib";
import readline from "node:readline";
import { once } from "node:events";
import { Encoder, Decoder, RECORD_FORMAT_VERSION, decisionRow, decodeDecision } from "./record-format.mjs";

if (!zlib.createZstdCompress) throw new Error("この Node には zstd が無い（Node 22.15 以降が必要）");

export class RecordWriter {
  constructor(file, header, { level = 9 } = {}) { // zstd の水準。9 は 3 より約3割小さく、書く時間は小さい（結果の文書）
    this.file = file;
    this.enc = new Encoder();
    this.out = fs.createWriteStream(file);
    this.z = zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_compressionLevel]: level } });
    this.z.pipe(this.out);
    this.gameIx = 0; this.decisions = 0; this.gameStart = 0; this.failures = 0; this.fallbacks = 0;
    this.closed = false;
    this.line(["H", { formatVersion: RECORD_FORMAT_VERSION, zstdLevel: level, ...header }]);
  }
  line(arr) {
    if (this.closed) throw new Error("閉じた記録に書こうとした");
    this.z.write(JSON.stringify(arr) + "\n");
  }
  /**
   * 溜まった分を圧縮してファイルへ流す。試合は同期で進むので、呼ばないと close まで全部がメモリに残る。
   * 試合ごとに呼ぶ（イベントループに一度戻し、zstd が追いつくまで待つ）
   */
  async flush() {
    await new Promise((r) => setImmediate(r));
    while (this.z.writableNeedDrain) await once(this.z, "drain");
  }
  /** 判断の段階1つ。fallback は、時間切れ・不正で教師の手に置き換えた印 */
  decision(d, fallback = 0) {
    const row = decisionRow(this.enc, this.gameIx, d, fallback);
    const add = this.enc.takeAdditions();
    if (add) this.line(add);
    this.line(row);
    this.decisions++;
    if (fallback) this.fallbacks++;
  }
  /** 試合1つ。この試合の判断の行の範囲（開始・個数）と gameIx を足して書く */
  game(row) {
    const g = { gameIx: this.gameIx, ...row, decisions: { start: this.gameStart, count: this.decisions - this.gameStart } };
    this.line(["G", g]);
    if (g.result && g.result.status !== "ok") this.failures++;
    this.gameIx++; this.gameStart = this.decisions;
    return g;
  }
  async close(extra = {}) {
    this.line(["E", { games: this.gameIx, decisions: this.decisions, failures: this.failures, fallbacks: this.fallbacks,
      dictionary: this.enc.dict.size, shapes: this.enc.shapes.size, ...extra }]);
    this.closed = true;
    this.z.end();
    await once(this.out, "finish");
    return { games: this.gameIx, decisions: this.decisions, bytes: fs.statSync(this.file).size };
  }

  /** 途中で止める（E の行を書かない。読むと終わりの行が無いので、使えない物と分かる） */
  async abort() {
    if (this.closed) return;
    this.closed = true;
    this.z.end();
    await once(this.out, "close").catch(() => {});
  }
}

/** 1行を読んで、種類ごとの値にする。判断は元の値に戻す */
function parseLine(dec, arr) {
  switch (arr[0]) {
    case "H": return { type: "header", header: arr[1] };
    case "W": dec.add(arr[1], arr[2]); return null;
    case "D": return { type: "decision", decision: decodeDecision(dec, arr) };
    case "G": return { type: "game", game: arr[1] };
    case "E": return { type: "end", end: arr[1] };
    default: throw new Error("知らない行の種類: " + arr[0]);
  }
}

export async function* readShard(file) {
  const dec = new Decoder();
  const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createZstdDecompress()), crlfDelay: Infinity });
  let header = null;
  for await (const text of rl) {
    if (!text) continue;
    const r = parseLine(dec, JSON.parse(text));
    if (!r) continue;
    if (r.type === "header") {
      header = r.header;
      if (header.formatVersion !== RECORD_FORMAT_VERSION) throw new Error(`記録の形の版が違う: ${header.formatVersion}（読めるのは ${RECORD_FORMAT_VERSION}）`);
    } else if (!header) throw new Error("頭の行が無い");
    yield r;
  }
}

/** 小さいファイルを一度に読む（試験・確認用）。{ header, games, decisions, end } */
export function readShardSync(file) {
  const dec = new Decoder();
  const out = { header: null, games: [], decisions: [], end: null };
  for (const text of zlib.zstdDecompressSync(fs.readFileSync(file)).toString("utf8").split("\n")) {
    if (!text) continue;
    const r = parseLine(dec, JSON.parse(text));
    if (!r) continue;
    if (r.type === "header") {
      out.header = r.header;
      if (r.header.formatVersion !== RECORD_FORMAT_VERSION) throw new Error(`記録の形の版が違う: ${r.header.formatVersion}（読めるのは ${RECORD_FORMAT_VERSION}）`);
    } else if (!out.header) throw new Error("頭の行が無い");
    else if (r.type === "decision") out.decisions.push(r.decision);
    else if (r.type === "game") out.games.push(r.game);
    else out.end = r.end;
  }
  return out;
}
