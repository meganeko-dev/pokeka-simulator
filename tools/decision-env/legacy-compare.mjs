// WP-1B B5: 旧トレーナー処理からカタログへ移す前と後で、同じ試合になるかを確かめる。
//
// 移した3枚（ハイパーボール、シアノ、ふしぎなアメ）は、旧処理とカタログの経路でログの文面が違う。
// そこで、その3枚を処理している間（applyTrainer の中）に出たログだけを除いて、試合のログ全体を比べる。
// それ以外のログ（その後のドロー、ワザ、勝敗など）がすべて同じなら、選んだカード・盤面・乱数の列が同じと言える。
//
//   node tools/decision-env/legacy-compare.mjs --before <移す前のリポジトリ> --after <移した後のリポジトリ> \
//        [--group main] [--look off] [--pairs 100] [--out 結果.json]
//
// 基準14組の組（tools/decision-env/baseline14.mjs の GROUPS）を、同じシード・同じ入れ替えで両方に流す。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const MOVED = ["ハイパーボール", "シアノ", "ふしぎなアメ"];

function argOf(name, def) { const i = process.argv.indexOf("--" + name); return i >= 0 ? process.argv[i + 1] : def; }

/** 1つのリポジトリで1試合を流し、3枚の処理の外のログと、3枚の処理の記録を返す */
async function loader(root) {
  const { loadSources } = await import(path.join(root, "tools/selfplay/engine-host.mjs"));
  const { playMatch } = await import(path.join(root, "tools/selfplay/match.mjs"));
  const { jobFactory, VARIANTS } = await import(path.join(root, "tools/decision-env/jobs.mjs"));
  const { GROUPS } = await import(path.join(root, "tools/decision-env/baseline14.mjs"));
  const loaded = loadSources(root);
  return {
    GROUPS, VARIANTS, sourceHash: loaded.sourceHash,
    run(a, b, look, seed, side, first) {
      const mk = jobFactory(root, loaded, a, b, look);
      const outside = [], uses = [];
      let depth = 0, cur = null;
      const out = playMatch({
        ...mk(seed, side, first), loaded,
        onEngine(win) {
          const lg = win.addLog;
          win.addLog = function (kind, text) {
            if (win.S && win.S.matchId === "lookahead") return lg.apply(this, arguments);
            if (depth > 0) cur.lines.push(String(text)); else outside.push(kind + "|" + String(text));
            return lg.apply(this, arguments);
          };
          const at = win.applyTrainer;
          win.applyTrainer = function (name, who) {
            const nm = typeof win.normalizeCardName === "function" ? win.normalizeCardName(name) : name;
            if (!MOVED.includes(nm) || (win.S && win.S.matchId === "lookahead")) return at.apply(this, arguments);
            const sd = win.S[who];
            cur = { name: nm, who, turn: win.S.turn, deckPokemon: sd.deck.filter((c) => c.kind === "pokemon").length, lines: [] };
            depth++;
            try { return at.apply(this, arguments); }
            finally { depth--; cur.pending = !!win.S.pending; uses.push(cur); cur = null; }
          };
        },
      });
      return { out, outside, uses };
    },
  };
}

const before = await loader(path.resolve(argOf("before")));
const after = await loader(path.resolve(argOf("after")));
const groups = argOf("group", "all") === "all" ? Object.keys(before.GROUPS) : argOf("group").split(",");
const looks = argOf("look", "both") === "both" ? [false, true] : [argOf("look") === "on"];
const pairsLimit = argOf("pairs", null);
const sha = (lines) => crypto.createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);

const result = { beforeSource: before.sourceHash, afterSource: after.sourceHash, rows: [] };
for (const g of groups) for (const look of looks) {
  const [a, b, pairs, s0] = before.GROUPS[g];
  const n = pairsLimit ? Math.min(+pairsLimit, pairs) : pairs;
  const row = { group: g, look: look ? "on" : "off", games: 0, sameOutside: 0, sameResult: 0, uses: {}, ultraBallNoPokemon: 0, firstDiff: [] };
  for (let s = s0; s < s0 + n; s++) for (const [side, first] of before.VARIANTS) {
    const x = before.run(a, b, look, s, side, first), y = after.run(a, b, look, s, side, first);
    row.games++;
    for (const u of y.uses) row.uses[u.name] = (row.uses[u.name] || 0) + 1;
    row.ultraBallNoPokemon += x.uses.filter((u) => u.name === "ハイパーボール" && u.deckPokemon === 0).length;
    const same = sha(x.outside) === sha(y.outside);
    if (same) row.sameOutside++;
    if (x.out.winner === y.out.winner && x.out.turns === y.out.turns && x.out.status === y.out.status) row.sameResult++;
    if (!same && row.firstDiff.length < 5) {
      let i = 0; while (i < x.outside.length && x.outside[i] === y.outside[i]) i++;
      // 分かれる直前に使った移したカード
      const lastUse = [...x.uses].reverse().find((u) => true);
      row.firstDiff.push({ seed: s, side, first, line: i, before: x.outside[i] || null, after: y.outside[i] || null,
        usesBefore: x.uses.map((u) => u.name + "@" + u.turn + (u.deckPokemon === 0 ? "(山札にポケモンなし)" : "")).slice(0, 12), lastUse: lastUse ? lastUse.name : null });
    }
  }
  result.rows.push(row);
  console.log(g, row.look, "games", row.games, "sameOutside", row.sameOutside, "sameResult", row.sameResult, "uses", JSON.stringify(row.uses), "ultraBallNoPokemon(before)", row.ultraBallNoPokemon);
}
if (argOf("out")) fs.writeFileSync(argOf("out"), JSON.stringify(result, null, 1));
