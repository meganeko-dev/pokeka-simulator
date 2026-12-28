// 観測とトラッカーの試験（WP-1B B6 の C7）。仕様書 第3.4節・第3.5節
//
// 1. トラッカーの正しさ（checkTracker）: トラッカーが出した事実・下限・上限が、本当の盤面と矛盾しないこと。
//    本当の盤面を読むのは、この確かめのためだけ（観測には入れない）。
// 2. 状態の組（samplePairs）: 自己対戦の試合の途中の判断の点で、盤面を一時的に変えて観測を作り直し、すぐに元へ戻す。
//    非公開の部分だけを変えた組（負の組）では、観測・候補・教師の選択が同じ。公開の部分を変えた組（正例）では、観測が変わる。
//    戻し忘れや副作用がないことは、試合の最後のログのハッシュが従来の試合と同じことで確かめる。
//
//   軸1  相手の手札の中身（枚数は同じ。相手の山札と入れ替える。トラッカーが確実と見ている分は残す）
//   軸2  両側の山札の並び（中身は同じ）。トラッカーが上を知っている分は残す
//   軸3  自分のサイドの中身（自分の山札と入れ替える。トラッカーで確定している間は、確定した名前の組を保つ入れ替えだけ）
//   軸4  相手のサイドの中身（相手の山札と入れ替える）
//   軸5  手札の並び（候補の並びは候補ID で動くだけ）
//   軸6  未来の乱数（乱数の状態だけを変える）
//   軸7  サーチの候補の内部順（自分の山札の並び。サーチの判断で）
//   軸9  相手のデッキの非公開の中身を別のデッキのカードに入れ替える（相手デッキ未知の条件で、公開された分は同じ）
//   軸13 教師の同点（手札の並び。教師の選択の同等クラスが同じ）
//   軸14 分析ログと prizeInfo の中身
//   軸1〜4 の組み合わせ（全部を同時に）
//   軸10・11・12（シャッフル・相手の手札・サイドの記憶の失効）は、トラッカーのシナリオの試験（decision-env-b6.test.mjs）で確かめる。
//   軸8（同名の別定義）は保留（仕様書のとおり）。
import fs from "node:fs";
import path from "node:path";
import { playMatch } from "../selfplay/match.mjs";
import { jobFactory } from "./jobs.mjs";
import { EntityIds, buildActionCandidates, teacherCandidateId } from "./action-candidates.mjs";
import { buildEffectDecision, isPortedEffect } from "./effect-candidates.mjs";
import { Tracker, buildObservation, hashOf, ALLOWLIST, attachTracker } from "./observation.mjs";
import { HandProvenance, checkKnownHandProvenance } from "./provenance.mjs";

const other = (k) => (k === "you" ? "cpu" : "you");
function bag(list) { const m = {}; for (const c of list) m[c.name] = (m[c.name] || 0) + 1; return m; }

/** トラッカーの事実が本当の盤面と矛盾しないか。矛盾の説明の列を返す（空なら正しい）。
 *  prov（provenance.mjs の HandProvenance）を渡すと、既知の相手の手札が公開の記録から説明できるかも確かめる（WP-2 準備） */
export function checkTracker(win, tracker, viewer, prov = null) {
  const S = win.S, t = tracker.view(win, viewer), bad = [];
  const deck = bag(S[viewer].deck), prizes = bag(S[viewer].prizes), o = other(viewer);
  if (t.selfPrizes) {
    const k = bag(t.selfPrizes.cards.flatMap((x) => Array(x.count).fill({ name: x.name })));
    if (JSON.stringify(Object.entries(k).sort()) !== JSON.stringify(Object.entries(prizes).sort())) bad.push("selfPrizes " + JSON.stringify(k) + " != " + JSON.stringify(prizes));
  }
  const listed = new Set(t.selfDeck.cards.map((x) => x.name));
  for (const x of t.selfDeck.cards) { const n = deck[x.name] || 0; if (n < x.min || n > x.max) bad.push(`selfDeck ${x.name} ${n} not in [${x.min},${x.max}] (${t.selfDeck.source})`); }
  for (const n of Object.keys(deck)) if (!listed.has(n)) bad.push("selfDeck missing " + n);
  for (const [who, owner] of [["self", viewer], ["opp", o]]) {
    const top = t.deckTop[who];
    if (!top) continue;
    const d = S[owner].deck;
    top.names.forEach((n, i) => { const c = d[d.length - 1 - i]; if (!c || c.name !== n) bad.push(`deckTop.${who}[${i}] ${n} != ${c && c.name}`); });
  }
  const oh = bag(S[o].hand);
  for (const x of t.oppKnownHand.cards) if ((oh[x.name] || 0) < x.count) bad.push(`oppKnownHand ${x.name}x${x.count} > ${oh[x.name] || 0}`);
  const list = {}; for (const c of tracker.deckLists[o]) list[c.name] = (list[c.name] || 0) + c.count;
  for (const x of t.oppSeenMin.cards) if ((list[x.name] || 0) < x.count) bad.push(`oppSeenMin ${x.name}x${x.count} > list ${list[x.name] || 0}`);
  if (prov) bad.push(...checkKnownHandProvenance(tracker, win, viewer, prov));
  return bad;
}

/** 観測の比較用の形（判断の文脈は外の段階で足すので、ここでは同じ物を足す） */
function obsOf(win, viewer, tracker, decision) { return hashOf(buildObservation(win, viewer, tracker, decision)); }

/** 一時的に変えて fn を呼び、必ず元へ戻す。トラッカーの記憶も保存して戻す（変えた盤面での update が記憶を変えないように） */
function withChange(win, tracker, change, fn) {
  const S = win.S;
  const saved = {};
  for (const k of ["you", "cpu"]) saved[k] = { hand: S[k].hand.slice(), deck: S[k].deck.slice(), prizes: S[k].prizes.slice(), trash: S[k].trash.slice() };
  const extra = { rng: win._rngState, rngState: S.rngState, prizeInfo: JSON.stringify(S.prizeInfo || null) };
  const tState = snapshotTracker(tracker);
  let out;
  try { change(); out = fn(); }
  finally {
    for (const k of ["you", "cpu"]) for (const z of ["hand", "deck", "prizes", "trash"]) S[k][z].splice(0, S[k][z].length, ...saved[k][z]);
    if (win._rngState !== extra.rng) win._rngState = extra.rng;
    S.rngState = extra.rngState;
    S.prizeInfo = JSON.parse(extra.prizeInfo);
    restoreTracker(tracker, tState);
  }
  return out;
}
function snapshotTracker(t) {
  const v = {};
  for (const k of ["you", "cpu"]) {
    const m = t.v[k];
    v[k] = { prizeKnown: m.prizeKnown && { ...m.prizeKnown }, prizeRefs: m.prizeRefs.slice(), deckTop: { you: m.deckTop.you && m.deckTop.you.slice(), cpu: m.deckTop.cpu && m.deckTop.cpu.slice() },
      oppKnown: { ...m.oppKnown }, oppHandRefs: m.oppHandRefs.slice(), oppSeenMin: { ...m.oppSeenMin }, oppRevealed: m.oppRevealed.slice(), pendingReveal: m.pendingReveal.map((x) => ({ ...x })), recentCame: m.recentCame.map((x) => ({ ...x })) };
  }
  return { v, publicRefs: new Set(t.publicRefs), stats: JSON.stringify(t.stats) };
}
function restoreTracker(t, s) {
  for (const k of ["you", "cpu"]) Object.assign(t.v[k], s.v[k]);
  t.publicRefs = s.publicRefs; t.stats = JSON.parse(s.stats);
}
/** 変えた盤面で、トラッカーの出入りの比較を走らせずに観測を作る（記憶は変えた前のまま） */
function frozen(t) { const u = t.update; t.update = () => {}; return () => { t.update = u; }; }

function shuffleInPlace(arr, rnd) { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } }
function lcg(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }

/**
 * 判断の点で軸と正例を試す。返り値: { points, byKind, restoredSame, trackerBad, axes: {名前: {n, obsDiffer, idsDiffer, teacherDiffer}}, positives: {項目: {n, changed}}, examples }
 */
export function samplePairs({ root, loaded, seeds, perGame = 40, look = false, matchup = ["dragapult-fire-v2", "basicbox-v3"], otherDeck = "mega-sharpedo-v1", maxPerKind = 1e9, onlyKinds = null, inspect = null }) {
  // inspect(d): 観測と候補から作った物（モデルの入力・点数など）の文字列。非公開の部分だけを変えたとき、これも同じことを確かめる（WP2-TRAIN-5）
  // onlyKinds: この種別の判断の点だけで組を作る（WP-2 準備の4。点の少ない種別を集める）。キーは種別、promote は promote:経路
  const kindKeyOf = (rec) => (rec.kind === "promote" ? "promote:" + rec.path : rec.kind);
  const mk = jobFactory(root, loaded, matchup[0], matchup[1], look);
  const otherList = JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/decks", otherDeck + ".json"), "utf8")).cards;
  const r = { points: 0, byKind: {}, restoredSame: true, trackerChecks: 0, trackerBad: [], axes: {}, positives: {}, examples: [], provenance: { arrivals: 0, explainedPublic: 0, explainedLine: 0, unexplained: 0 } };
  const ax = (k) => r.axes[k] || (r.axes[k] = { n: 0, obsDiffer: 0, idsDiffer: 0, teacherDiffer: 0, ...(inspect ? { inspectDiffer: 0 } : {}) });
  const pos = (k) => r.positives[k] || (r.positives[k] = { n: 0, changed: 0 });
  const ex = (o) => { if (r.examples.length < 30) r.examples.push(o); };
  for (const seed of seeds) {
    const job = mk(seed, "you", "you");
    const ents = new EntityIds();
    const tracker = new Tracker({ you: job.decks.you.cards, cpu: job.decks.cpu.cards });
    const rnd = lcg(seed * 7 + 1);
    let n = 0, prov = null;
    const res = playMatch({
      ...job, loaded,
      onEngine(win) {
        const trackSeen = attachTracker(win, tracker);
        prov = new HandProvenance(win).attach(); // 既知の相手の手札の出所（トラッカーとは別の作り方）
        win.__decisionTap = (rec) => {
          const S = win.S;
          if (!S || S.matchId === "lookahead" || rec.kind === "note" || rec.kind === "actionApplied" || rec.kind === "evolveTarget") return;
          trackSeen(rec); // 見た事実をトラッカーへ（worker.mjs と同じ）
          for (const k of ["you", "cpu"]) { r.trackerChecks++; const bad = checkTracker(win, tracker, k, prov); if (bad.length && r.trackerBad.length < 20) r.trackerBad.push({ seed, turn: S.turn, viewer: k, bad }); }
          if (n >= perGame) return;
          const isAction = rec.kind === "action";
          if (!isAction && !isPortedEffect(rec)) return;
          const actor = isAction ? rec.actor : (rec.actor || (rec.ctx && rec.ctx.actorKey));
          const kindKey = rec.kind;
          if (onlyKinds && !onlyKinds.includes(kindKeyOf(rec))) return;
          if ((r.byKind[onlyKinds ? kindKeyOf(rec) : kindKey] || 0) >= maxPerKind) return;
          // 候補と教師（今の CPU）の選択を作る関数
          const cands = () => {
            if (isAction) { const v = win.projectView(S, actor); return buildActionCandidates(win, actor, win.legalMoves(v, actor), ents).candidates.map((c) => c.candidateId).join("|"); }
            const d = buildEffectDecision(win, rec, ents); return d.candidates.map((c) => c.candidateId + "x" + (c.count || 1)).join("|");
          };
          const teacher = () => {
            if (isAction) {
              const v = win.projectView(S, actor); const L = win.legalMoves(v, actor); const ch = win.cpuChooseAction(v, L, actor, {});
              const id = teacherCandidateId(win, actor, ch, ents).candidateId;
              // 同等クラス（仕様書 軸13）: 手札の同じ名前のカードは区別しない（どの1枚かは手札の並びの違いだけ）
              const card = ch && ch.handIndex != null ? S[actor].hand[ch.handIndex] : null;
              return card && id ? id.replace(/^([A-Za-z]+:)h\d+/, "$1" + card.name) : id;
            }
            if (!rec.spec || !rec.spec.auto) return null; // 選び方を作り直せない種別（教師は決まった値）
            const d0 = buildEffectDecision(win, rec, ents);
            const vals = rec.spec.auto(rec.spec.candidates);
            return d0.idsOfValues(vals).slice().sort().join(",");
          };
          if (!isAction) { const d0 = buildEffectDecision(win, rec, ents); if (d0.autoResolvedReason) return; }
          else { if (rec.legal.filter((m) => m.legal).length < 2) return; }
          n++; r.points++; { const bk = onlyKinds ? kindKeyOf(rec) : kindKey; r.byKind[bk] = (r.byKind[bk] || 0) + 1; }
          const decision = { kind: kindKey };
          const look = !inspect ? () => null : () => {
            const observation = buildObservation(win, actor, tracker, decision);
            if (isAction) { const c = buildActionCandidates(win, actor, win.legalMoves(win.projectView(S, actor), actor), ents).candidates; return inspect({ kind: "action", subtype: null, source: null, actor, effectOwner: actor, observation, candidates: c, legalMask: c.map(() => true) }); }
            const e = buildEffectDecision(win, rec, ents);
            return inspect({ kind: e.kind, subtype: e.subtype, source: e.source, actor, effectOwner: e.effectOwner, observation, candidates: e.candidates, legalMask: e.candidates.map(() => true) });
          };
          const base = { o: obsOf(win, actor, tracker, decision), c: cands(), t: teacher(), x: look() };
          const unfreeze = frozen(tracker);
          prov.paused = true; // 一時的に変えた盤面は出所の記録に入れない
          try {
            const me = S[actor], op = S[other(actor)], tv = tracker.view(win, actor);
            const negative = (name, change, { teacherToo = true, idsToo = true } = {}) => {
              const x = withChange(win, tracker, change, () => ({ o: obsOf(win, actor, tracker, decision), c: idsToo ? cands() : null, t: teacherToo ? teacher() : null, x: look() }));
              const a = ax(name); a.n++;
              if (inspect && x.x !== base.x) { a.inspectDiffer++; ex({ axis: name, seed, turn: S.turn, kind: kindKey, what: "inspect" }); }
              if (x.o !== base.o) { a.obsDiffer++; ex({ axis: name, seed, turn: S.turn, kind: kindKey, what: "obs" }); }
              if (idsToo && x.c !== base.c) { a.idsDiffer++; ex({ axis: name, seed, turn: S.turn, kind: kindKey, what: "ids", base: base.c.slice(0, 200), x: x.c.slice(0, 200) }); }
              if (teacherToo && x.t !== base.t) { a.teacherDiffer++; ex({ axis: name, seed, turn: S.turn, kind: kindKey, what: "teacher", base: base.t, x: x.t }); }
            };
            const positive = (name, change) => {
              const x = withChange(win, tracker, change, () => obsOf(win, actor, tracker, decision));
              const p = pos(name); p.n++; if (x !== base.o) p.changed++;
            };
            // 相手の手札の確実な分を除いた、入れ替えてよい札
            const knownOpp = {}; for (const c of tv.oppKnownHand.cards) knownOpp[c.name] = c.count;
            const keepTop = (k) => { const who = k === actor ? "self" : "opp"; return tv.deckTop[who] ? tv.deckTop[who].names.length : 0; };
            // a の札を b の札と入れ替える（keep(名前) の分は a に残す）。b が山札なら、トラッカーが上を知っている分は使わない
            const swapHidden = (a, b, keep) => {
              const kept = {}; const ia = [];
              a.forEach((c, i) => { if (keep && (kept[c.name] || 0) < (keep[c.name] || 0)) kept[c.name] = (kept[c.name] || 0) + 1; else ia.push(i); });
              const lim = b === S.you.deck ? b.length - keepTop("you") : b === S.cpu.deck ? b.length - keepTop("cpu") : b.length;
              const ib = b.slice(0, lim).map((_, i) => i); shuffleInPlace(ib, rnd);
              const m = Math.min(ia.length, ib.length);
              for (let i = 0; i < m; i++) { const x = a[ia[i]]; a[ia[i]] = b[ib[i]]; b[ib[i]] = x; }
            };
            // サーチ・上を見る判断の間は、山札の中身や上の札が候補そのものなので、山札を変える軸はしない
            const deckIsCandidate = rec.kind === "search" || rec.kind === "lookTop";
            negative("1 相手の手札", () => swapHidden(op.hand, op.deck, knownOpp));
            if (!deckIsCandidate) {
              negative("2 山札の並び", () => { for (const k of ["you", "cpu"]) { const d = S[k].deck, kt = keepTop(k), body = d.slice(0, d.length - kt); shuffleInPlace(body, rnd); d.splice(0, d.length - kt, ...body); } });
              if (!tv.selfPrizes) negative("3 自分のサイド", () => swapHidden(me.prizes, me.deck, null));
              else negative("3 自分のサイド（確定中: 同じ名前の札どうし）", () => { const d = me.deck; me.prizes.forEach((c, i) => { const j = d.findIndex((x, jj) => jj < d.length - keepTop(actor) && x.name === c.name && x !== c); if (j >= 0) { me.prizes[i] = d[j]; d[j] = c; } }); });
              negative("4 相手のサイド", () => swapHidden(op.prizes, op.deck, null));
              negative("1〜4 の組み合わせ", () => { swapHidden(op.hand, op.deck, knownOpp); swapHidden(op.prizes, op.deck, null); if (!tv.selfPrizes) swapHidden(me.prizes, me.deck, null); for (const k of ["you", "cpu"]) { const d = S[k].deck, kt = keepTop(k), body = d.slice(0, d.length - kt); shuffleInPlace(body, rnd); d.splice(0, d.length - kt, ...body); } });
              negative("9 相手のデッキの非公開の中身", () => {
                const pool = otherList.flatMap((c) => Array.from({ length: c.count || 1 }, () => ({ name: win.normalizeCardName ? win.normalizeCardName(c.name) : c.name, kind: c.kind })));
                shuffleInPlace(pool, rnd);
                let i = 0; const repl = (arr, keep) => { const kept = {}; arr.forEach((c, j) => { if (keep && (kept[c.name] || 0) < (keep[c.name] || 0)) { kept[c.name] = (kept[c.name] || 0) + 1; return; } arr[j] = pool[i++ % pool.length]; }); };
                repl(op.hand, knownOpp); repl(op.deck, null); repl(op.prizes, null);
              }, { teacherToo: true });
            }
            // 軸5・13・シナリオ24: 手札の並び（候補の提示順の元）を変えても、候補ID の集合と並び、教師の選択は同じ
            negative("5 手札の並び（13 教師の同点）", () => { shuffleInPlace(me.hand, rnd); });
            negative("6 未来の乱数", () => { win._rngState = (win._rngState ^ 0x9e3779b9) >>> 0; S.rngState = ((S.rngState || 0) ^ 0x9e3779b9) >>> 0; });
            if (rec.kind === "search" && rec.spec) {
              const keepC = rec.spec.candidates.slice();
              try { negative("7 サーチの候補の内部順", () => { me.deck.reverse(); rec.spec.candidates.reverse(); }); }
              finally { rec.spec.candidates.splice(0, rec.spec.candidates.length, ...keepC); }
            }
            negative("14 分析ログと prizeInfo", () => { if (S.prizeInfo) for (const k of ["you", "cpu"]) if (S.prizeInfo[k]) { S.prizeInfo[k].memo = { names: { "ダミー": 6 } }; S.prizeInfo[k].stats = { applied: 999, changed: 999 }; } });
            // 正例: 公開の項目を1つずつ変えると、観測が変わる
            positive("self.hand", () => { if (me.hand.length) me.hand[0] = { name: me.hand[0].name === "基本雷エネルギー" ? "基本炎エネルギー" : "基本雷エネルギー", kind: "energy" }; else me.hand.push({ name: "基本雷エネルギー", kind: "energy" }); });
            positive("self.handCount / opp.handCount", () => { op.hand.push(op.deck.pop()); });
            positive("self.deckCount", () => { me.deck.pop(); });
            if (me.prizes.length) positive("self.prizeCount", () => { me.prizes.pop(); });
            positive("self.trash", () => { me.trash.push({ name: "ボスの指令", kind: "trainer" }); });
            positive("opp.trash", () => { op.trash.push({ name: "ボスの指令", kind: "trainer" }); });
            for (const [nm, f] of [["damage", (p) => { p.dmg = (p.dmg || 0) + 10; }], ["hp", (p) => { p.hp += 10; }], ["conditions", (p) => { p.conditions = (p.conditions || []).concat(["poisoned"]); }],
              ["energies", (p) => { p.energies = p.energies.concat([{ name: "基本雷エネルギー", kind: "energy", type: "lightning" }]); }], ["tool", (p) => { p.tool = { name: p.tool && p.tool.name === "ふうせん" ? "勇気のおまもり" : "ふうせん" }; }], ["evolvedFrom", (p) => { p.evo = (p.evo || []).concat(["ダミー"]); }]]) {
              const p = me.active || op.active;
              if (!p || !S.setupComplete) continue;
              const keep = JSON.stringify({ dmg: p.dmg, hp: p.hp, c: p.conditions, e: p.energies.length, t: p.tool, evo: p.evo });
              const saved = { dmg: p.dmg, hp: p.hp, conditions: p.conditions, energies: p.energies, tool: p.tool, evo: p.evo };
              const pp = pos("field." + nm); pp.n++;
              f(p); const x = obsOf(win, actor, tracker, decision); Object.assign(p, saved);
              if (x !== base.o) pp.changed++;
              if (keep !== JSON.stringify({ dmg: p.dmg, hp: p.hp, c: p.conditions, e: p.energies.length, t: p.tool, evo: p.evo })) throw new Error("場のポケモンを戻せなかった");
            }
            const flags = [["global.stadium", () => { const s = [S.stadium, S.stadiumOwner]; S.stadium = S.stadium === "ゼロの大空洞" ? "ジムのスタジアム" : "ゼロの大空洞"; S.stadiumOwner = actor; return () => { [S.stadium, S.stadiumOwner] = s; }; }],
              ["global.turnFlags", () => { const s = S.turnActions; S.turnActions = { ...(s || {}), retreated: !(s && s.retreated) }; return () => { S.turnActions = s; }; }],
              ["self.turnUsage", () => { const s = me.supporterUsed; me.supporterUsed = !s; return () => { me.supporterUsed = s; }; }],
              ["history", () => { const mh = S.moveHistory; mh.push({ seq: -1, matchId: S.matchId, type: "playTrainer", player: other(actor), cardName: "ボスの指令", turn: S.turn }); return () => { mh.pop(); }; }]];
            for (const [nm, f] of flags) { const back = f(); const x = obsOf(win, actor, tracker, decision); back(); const p = pos(nm); p.n++; if (x !== base.o) p.changed++; }
            // サーチの判断の参照: 山札の中身を変える（候補に無い名前の札を入れる）と、その判断の候補が変わる
            if (rec.kind === "search" && rec.spec) {
              const keepC = rec.spec.candidates.slice();
              try {
                const x = withChange(win, tracker, () => { const c = { name: "ボスの指令", kind: "trainer" }; me.deck.unshift(c); rec.spec.candidates.push({ value: c, label: c.name }); }, () => cands());
                const p = pos("search の候補（山札の中身）"); p.n++; if (x !== base.c) p.changed++;
              } finally { rec.spec.candidates.splice(0, rec.spec.candidates.length, ...keepC); }
            }
            { const p = pos("decision.selectedSoFar"); p.n++; if (obsOf(win, actor, tracker, { kind: kindKey, selectedSoFar: ["x"] }) !== base.o) p.changed++; }
            { const p = pos("decision.repeatIndex"); p.n++; if (obsOf(win, actor, tracker, { kind: kindKey, repeatIndex: 3 }) !== base.o) p.changed++; }
          } finally { unfreeze(); prov.paused = false; }
          const after = { o: obsOf(win, actor, tracker, decision), c: cands() };
          if (after.o !== base.o || after.c !== base.c) { r.restoredSame = false; ex({ seed, turn: S.turn, kind: kindKey, what: "notRestored" }); }
        };
      },
    });
    const plain = playMatch({ ...job, loaded });
    if (prov) { prov.boundary(); for (const k of Object.keys(r.provenance)) r.provenance[k] += prov.stats[k]; }
    if (res.logHash !== plain.logHash) r.restoredSame = false;
  }
  return r;
}

export { ALLOWLIST };
