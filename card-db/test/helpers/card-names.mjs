// 評価用デッキのファイルに残る旧名を、アプリと同じ読み替え（index.html の CARD_NAME_ALIASES）で今の名前にする。
import fs from "node:fs";
import vm from "node:vm";

const line = fs.readFileSync(new URL("../../../index.html", import.meta.url), "utf8").match(/^var CARD_NAME_ALIASES=(\{.*?\});/m);
if (!line) throw new Error("index.html に CARD_NAME_ALIASES が見つからない");
const ALIASES = vm.runInNewContext(`(${line[1]})`);
export const currentName = (name) => ALIASES[name] ?? name;
