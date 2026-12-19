// 試合の設定を、自己対戦 CLI（tools/selfplay/run.mjs）と同じ作り方で作る（WP-1B B1）。
// --swap both と同じ4通り（デッキAの側 × 先攻）を、シード1つにつき作る。方針は baseline、先読みの設定は lookahead-default.json。
import fs from "node:fs";
import path from "node:path";
import { createEngine, runIn } from "../selfplay/engine-host.mjs";
import { DEFAULT_LIMITS } from "../selfplay/match.mjs";
import { resolvePolicy } from "../selfplay/policy.mjs";

export const MATCHUPS = {
  main: ["dragapult-fire-v2", "basicbox-v3"],
  light: ["mega-sharpedo-v1", "basicbox-v3"],
  heavy: ["crustle-v1", "basicbox-v3"],
};

export function loadDeck(root, id) {
  const data = JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/decks", id + ".json"), "utf8"));
  return data;
}

/** デッキ別の既定のうち、このデッキの60枚に一致する項目（なければ null）。tools/selfplay/run.mjs の engineDeckDefault と同じ */
export function deckDefaultFor(loaded, deck) {
  const { win } = createEngine(loaded);
  return JSON.parse(runIn(win, "JSON.stringify(window.cpuDeckDefaultEntry?window.cpuDeckDefaultEntry(" + JSON.stringify(deck.cards) + "):null)"));
}

export function jobFactory(root, loaded, aId, bId, look) {
  const base = (() => { const { win } = createEngine(loaded); return JSON.parse(runIn(win, "JSON.stringify(window.CPU_POLICY_BASELINE)")); })();
  const A = loadDeck(root, aId), B = loadDeck(root, bId);
  // デッキ別の既定（js/cpu-policy.js の CPU_DECK_DEFAULTS）を、自己対戦 CLI と同じく既定の次に重ねる
  const pA = resolvePolicy("baseline", base, { deck: aId, vsDeck: bId, deckDefault: deckDefaultFor(loaded, A) }).resolved;
  const pB = resolvePolicy("baseline", base, { deck: bId, vsDeck: aId, deckDefault: deckDefaultFor(loaded, B) }).resolved;
  const lookCfg = JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/policies/lookahead-default.json"), "utf8"));
  /** variant: [デッキAの側, 先攻] */
  return (seed, aSide, first) => {
    const aIsYou = aSide === "you";
    return {
      matchId: `${aId}-${bId}-${look ? "on" : "off"}-${seed}-${aSide}-${first}`, seed, first, limits: { ...DEFAULT_LIMITS },
      decks: { you: aIsYou ? A : B, cpu: aIsYou ? B : A },
      lookahead: { you: look, cpu: look }, lookaheadConfig: lookCfg,
      policies: { you: aIsYou ? pA : pB, cpu: aIsYou ? pB : pA },
    };
  };
}

export const VARIANTS = [["you", "you"], ["you", "cpu"], ["cpu", "you"], ["cpu", "cpu"]];
