// 番の行動の候補ID を群に分ける（WP2-DIAG-2 の切り分けと、WP2-TRAIN-4 の重み付きの学習で同じ分け方を使う）。
export const ACTION_GROUPS = ["attack", "attachEnergy", "trainer", "evolve", "retreat", "endTurn", "other"];
export function actionGroupOf(candidateId) {
  const t = String(candidateId).split(":")[0];
  if (t === "playTrainer") return "trainer";
  if (["attack", "attachEnergy", "evolve", "retreat", "endTurn"].includes(t)) return t;
  return "other"; // playBasic・attachTool・useAbility・useHandAbility・useGrantedAction
}
