// 学習・評価の道具が使う入口。重みの形を見て、今までの形（A0・A1・B0・B、model.mjs）か C0（c0.mjs）で計算する。
// 画面には配信しない（画面は model.mjs だけを読む）。
import fs from "node:fs";
import * as A from "./model.mjs";
import { C0_FORMAT, decodeC0, evaluateC0 } from "./c0.mjs";

export { pickIndex } from "./model.mjs";
export const decodeModel = (obj, V) => (obj.format === C0_FORMAT ? decodeC0(obj, V) : A.decodeModel(obj, V));
export const loadModel = (file, V) => decodeModel(JSON.parse(fs.readFileSync(file, "utf8")), V);
export const evaluateDecision = (M, e, withValue = true, trace = null) => (M.kind === "c0" ? evaluateC0(M, e, withValue, trace) : A.evaluateDecision(M, e, withValue, trace));
export const scoreCandidates = (M, e) => evaluateDecision(M, e, false).scores;
