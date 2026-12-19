// シャッフルを通らない経路の洗い出し（WP-1B B3 の必須確認。段階計画 第3節の B3、仕様書 第2.4節）。
//
//   node tools/decision-env/shuffle-paths.mjs            … 静的な読みの結果を JSON で出す
//
// カタログの効果プログラムを読み、山札をサーチする手順（searchDeck）ごとに、その後のシャッフル（shuffleDeck）を
// 必ず通るかを、エンジンの手順の進め方（js/catalog-engine.js の catAdvance・execStep）に合わせて調べる。
// 通らない可能性がある経路を、次の4つに分けて挙げる。
//   decline      任意の効果（optional の枠）の中でサーチした後、同じ枠の中で辞退が起き、枠の中のシャッフルが飛ばされる。
//                辞退の起き方: CPU は「ちょうどN個」の選択（chooseCards・付いているエネルギー）で足りないとき（declineOptional）。
//                人間は、枠の中の選択の画面の「使わない」（最初の手順が選択で、先に「使いますか」を聞かない枠だけ）。
//   branch       シャッフルが、サーチを含まない条件の枠（if・branch）の中にだけある。
//   loop         シャッフルが、サーチを含まない繰り返しの枠（forEach・repeat）の中にだけある（0回なら通らない）。
//   noShuffle    サーチの後に、同じ側のシャッフルがどこにもない。
// 候補0件（サーチで選べるカードが無い）と、選ぶ途中の中断（CPU の経路では起きない。人間の経路は止まって再開する）は、
// 手順を飛ばさない（searchDeck は何も束縛せずに次の手順へ進む）ので、経路を増やさない。これは試験で確かめる
// （card-db/test/decision-env-b3.test.mjs）。
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELECT_OPS = new Set(["chooseCards", "choosePokemon", "chooseTarget", "searchDeck", "chooseNumber", "chooseOption", "lookAtDeck"]);
const ASKS_FIRST = new Set(["chooseCards", "choosePokemon", "chooseTarget", "searchDeck", "chooseNumber", "chooseOption"]); // この手順で始まる枠は「使いますか」を先に聞かない

export function loadSnapshot(root) {
  const src = fs.readFileSync(path.join(root, "js/catalog-snapshot.js"), "utf8");
  const c = { window: {} }; vm.createContext(c); vm.runInContext(src, c);
  return c.window.CATALOG_SNAPSHOT;
}

/** 手順の木を、親の枠の列（[{kind, list, index, node}]）付きで1つずつ渡す */
function walk(list, frames, visit) {
  (list || []).forEach((st, i) => {
    const here = frames.concat([{ list, index: i, node: st }]);
    visit(st, here);
    for (const key of ["steps", "elseSteps"]) if (Array.isArray(st[key])) walk(st[key], here.concat([{ container: st, key }]), visit);
    if (st.op === "branch" && st.cases) for (const k of Object.keys(st.cases)) walk(st.cases[k], here.concat([{ container: st, key: "case:" + k }]), visit);
  });
}

/** 1つの効果プログラム（steps）を調べる。onEvolve: 進化したときの特性（エンジンが全体を optional の枠で包む） */
export function analyzeProgram(steps, { onEvolve = false } = {}) {
  const root = onEvolve ? [{ op: "optional", steps, __wrapped: true }] : steps;
  const searches = [], shuffles = [];
  walk(root, [], (st, frames) => {
    if (st.op === "searchDeck") searches.push({ st, frames });
    if (st.op === "shuffleDeck" && st.owner !== "opponent") shuffles.push({ st, frames });
  });
  return searches.map(({ st, frames }) => {
    const containers = frames.filter((f) => f.container); // 外から内へ
    const after = [];
    for (const sh of shuffles) {
      // 実行の順でサーチより後か: 共通の親の列で、シャッフル側の位置がサーチ側より後
      const sf = sh.frames;
      let k = 0;
      while (k < sf.length && k < frames.length && sf[k].list === frames[k].list && sf[k].index === frames[k].index) k++;
      // 位置 k の list は共通（list が同じ）でなければならない
      if (k >= sf.length || k >= frames.length || sf[k].list !== frames[k].list) continue;
      if (sf[k].index <= frames[k].index) continue;
      // シャッフルを囲む、サーチと共通でない枠
      const shContainers = sf.slice(k + 1).filter((f) => f.container);
      after.push({ sh, shContainers, commonDepth: k });
    }
    const paths = [];
    if (!after.length) paths.push({ type: "noShuffle" });
    // 少なくとも1つ、条件の枠に入っていないシャッフルがあれば、branch・loop の心配はない
    const unconditional = after.filter((a) => !a.shContainers.some((f) => ["if", "branch", "forEach", "repeat", "optional"].includes(f.container.op)));
    if (after.length && !unconditional.length) {
      const ops = [...new Set(after.flatMap((a) => a.shContainers.map((f) => f.container.op)))];
      paths.push({ type: ops.some((o) => o === "forEach" || o === "repeat") ? "loop" : "branch", containers: ops });
    }
    // 辞退: サーチを囲む optional の枠の中で、サーチの後に辞退が起きうる手順があり、
    // 条件のないシャッフルがすべて、その枠の中にある
    for (const oc of containers.filter((f) => f.container.op === "optional")) {
      const optSteps = oc.container.steps;
      const insideAfter = [];
      walk(optSteps, [], (s2, fr2) => { insideAfter.push({ s2, fr2 }); });
      const searchIdx = insideAfter.findIndex((x) => x.s2 === st);
      const later = insideAfter.slice(searchIdx + 1).map((x) => x.s2);
      const cpuDecline = later.filter((s2) => s2.op === "chooseCards" && s2.selectionRequirement === "mandatoryExact" && s2.count && s2.count.kind === "fixed");
      const first = optSteps[0];
      const humanAsksFirst = oc.container.__wrapped || !(first && ASKS_FIRST.has(first.op));
      const humanDecline = humanAsksFirst ? [] : later.filter((s2) => SELECT_OPS.has(s2.op));
      if (!cpuDecline.length && !humanDecline.length) continue;
      const shufflesOutside = unconditional.filter((a) => !insideContainer(a.sh.frames, oc.container));
      if (unconditional.length && !shufflesOutside.length) {
        paths.push({ type: "decline", cpu: cpuDecline.map((s2) => s2.op), human: humanDecline.map((s2) => s2.op) });
      }
    }
    return { search: { bind: st.bind || null, count: st.count, optional: st.selectionRequirement === "optional" }, shuffles: after.length, paths };
  });
}
function insideContainer(frames, container) { return frames.some((f) => f.container === container); }

export function analyzeCatalog(root) {
  const S = loadSnapshot(root);
  const defName = new Map(S.definitions.map((d) => [d.definitionId, d.name]));
  const out = [];
  for (const a of S.actions) {
    const steps = a.effectProgram && a.effectProgram.steps;
    if (!steps || !JSON.stringify(steps).includes('"searchDeck"')) continue;
    const onEvolve = !!(a.trigger && a.trigger.type === "on_evolve");
    const res = analyzeProgram(steps, { onEvolve });
    out.push({ actionId: a.id, card: defName.get(a.definitionId) || null, kind: a.kind, name: a.name, onEvolve, searches: res });
  }
  const flat = out.flatMap((p) => p.searches.map((s) => ({ ...s, card: p.card, actionId: p.actionId })));
  return {
    programsWithSearch: out.length,
    searchSteps: flat.length,
    searchesWithoutAnyBypass: flat.filter((s) => !s.paths.length).length,
    bypass: flat.filter((s) => s.paths.length).map((s) => ({ card: s.card, actionId: s.actionId, bind: s.search.bind, paths: s.paths })),
    programs: out,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const r = analyzeCatalog(root);
  console.log(JSON.stringify({ programsWithSearch: r.programsWithSearch, searchSteps: r.searchSteps, searchesWithoutAnyBypass: r.searchesWithoutAnyBypass, bypass: r.bypass }, null, 1));
}
