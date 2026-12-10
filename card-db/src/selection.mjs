// 候補数と必要数の関係から、選択待ち（pendingSelection）の作り方を決める。
//
// レビュー指摘への対応:
// - コストで fixed 2 が必要で候補が1件しかなければ宣言不可。
// - 解決時処理で fixed 2 を可能な限り選ぶ効果は、候補1件なら1件で確定できる
//   （pendingSelection の min/max が候補数に合わせて 1 になる）。0件回答は拒否される。
// - 候補0件で skipIfNoCandidates: true なら選択待ちを作らない。
// - optional / upTo は候補があっても0件で確定できる。
//
// 「候補がいなければ飛ばす」（skipIfNoCandidates）と
// 「候補がいても断れる」（selectionRequirement: "optional"）は独立に扱う。

function deriveDesiredRange({ count, min, max }) {
  if (count !== undefined) {
    switch (count.kind) {
      case "fixed":
        return { desiredMin: count.value, desiredMax: count.value };
      case "upTo":
        return { desiredMin: 0, desiredMax: count.value };
      case "any":
        // 「好きなだけ」。上限は候補数で頭打ちになる（設計書 v1.2.5）。
        return { desiredMin: 0, desiredMax: Number.MAX_SAFE_INTEGER };
      case "all":
        return { desiredMin: null, desiredMax: null }; // 候補全件（呼び出し側で確定）
      default:
        throw new Error(`planSelection: 未対応の count.kind: ${String(count.kind)}`);
    }
  }
  if (min === undefined || max === undefined) {
    throw new Error("planSelection: count か min/max のどちらかが必要");
  }
  return { desiredMin: min, desiredMax: max };
}

/**
 * 選択の計画を立てる。
 *
 * @param {object} input
 * @param {number} input.candidateCount 候補の件数
 * @param {{kind: string, value?: number}} [input.count] CountSpec（fixed / upTo / all / any）
 * @param {number} [input.min] count を使わない場合の最小選択数（候補が存在する場合の値）
 * @param {number} [input.max] count を使わない場合の最大選択数
 * @param {string} input.selectionRequirement mandatoryIfCandidates / optional / mandatoryExact
 * @param {boolean} input.skipIfNoCandidates 候補0件で選択待ちを作らず読み飛ばすか
 * @param {"cost" | "resolution"} [input.phase] コスト支払いか、解決時処理か
 * @returns {{
 *   status: "pending" | "skip" | "cannotDeclare",
 *   canDeclare: boolean,
 *   createsPendingSelection: boolean,
 *   pendingSelection: null | { min: number, max: number, candidateCount: number, selectionRequirement: string },
 *   reason: string,
 * }}
 */
export function planSelection(input) {
  const {
    candidateCount,
    count,
    min,
    max,
    selectionRequirement,
    skipIfNoCandidates,
    phase = "resolution",
  } = input;
  if (!Number.isInteger(candidateCount) || candidateCount < 0) {
    throw new Error("planSelection: candidateCount は0以上の整数でなければならない");
  }
  if (selectionRequirement === undefined || skipIfNoCandidates === undefined) {
    throw new Error("planSelection: selectionRequirement と skipIfNoCandidates の明示が必須");
  }

  let { desiredMin, desiredMax } = deriveDesiredRange({ count, min, max });
  if (desiredMin === null) {
    // count: all は候補全件が対象。選択待ちは作らない。
    return {
      status: "skip",
      canDeclare: true,
      createsPendingSelection: false,
      pendingSelection: null,
      reason: "count: all のため候補全件が自動的に対象になる",
    };
  }

  // コストは不足したら宣言できない。部分支払いは認めない。
  if (phase === "cost" && candidateCount < desiredMin) {
    return {
      status: "cannotDeclare",
      canDeclare: false,
      createsPendingSelection: false,
      pendingSelection: null,
      reason: `コストに${desiredMin}件必要だが候補は${candidateCount}件しかない`,
    };
  }

  // 候補0件で読み飛ばす指定なら、選択待ちを作らない。
  if (candidateCount === 0 && skipIfNoCandidates) {
    return {
      status: "skip",
      canDeclare: true,
      createsPendingSelection: false,
      pendingSelection: null,
      reason: "候補0件で skipIfNoCandidates: true のため選択待ちを作らない",
    };
  }

  // 解決時処理は可能な範囲で行う。必要数に候補が足りなければ、
  // min/max を候補数に合わせて縮める（fixed 2・候補1件なら min=max=1）。
  // optional / upTo は min 0 のまま。
  const effectiveMax = Math.min(desiredMax, candidateCount);
  const effectiveMin =
    selectionRequirement === "optional" ? 0 : Math.min(desiredMin, candidateCount);

  return {
    status: "pending",
    canDeclare: true,
    createsPendingSelection: true,
    pendingSelection: {
      min: effectiveMin,
      max: effectiveMax,
      candidateCount,
      selectionRequirement,
    },
    reason:
      candidateCount === 0
        ? "候補0件だが skipIfNoCandidates: false のため確認の選択待ちを作る（山札確認など）"
        : effectiveMin < desiredMin
          ? `候補${candidateCount}件が必要数${desiredMin}件に足りないため、可能な範囲（${effectiveMin}件）で確定する`
          : "候補から選択する",
  };
}

/**
 * 選択結果として変数に束縛するリストを返す。
 *
 * 選択を読み飛ばした場合も未束縛にはせず、空リストを束縛する。
 * これにより後続の forEach は、候補0件なら0回、候補があれば
 * 選ばれた件数だけ実行される。
 */
export function selectionBinding(plan, answerIds = [], candidateIds) {
  if (!plan || typeof plan !== "object") {
    throw new Error("selectionBinding: plan が必要");
  }
  if (plan.status === "skip") {
    if (!Array.isArray(answerIds) || answerIds.length !== 0) {
      throw new Error("selectionBinding: 読み飛ばした選択への回答は空でなければならない");
    }
    return [];
  }
  if (plan.status === "cannotDeclare") {
    throw new Error("selectionBinding: 宣言不可の選択は束縛できない");
  }
  const validation = validateSelectionAnswer(plan.pendingSelection, answerIds, candidateIds);
  if (!validation.ok) {
    throw new Error(`selectionBinding: ${validation.errors.join("; ")}`);
  }
  return [...answerIds];
}

/**
 * chooseNumber の回答を数値として束縛する。0も回答済みの値である。
 */
export function numberBinding(answer, { min, max } = {}) {
  if (!Number.isInteger(answer)) {
    throw new Error("numberBinding: 回答は整数でなければならない");
  }
  if (min !== undefined && answer < min) {
    throw new Error(`numberBinding: 回答は${min}以上でなければならない`);
  }
  if (max !== undefined && answer > max) {
    throw new Error(`numberBinding: 回答は${max}以下でなければならない`);
  }
  return answer;
}

/**
 * chooseOption の回答を選択肢IDとして束縛する。
 */
export function optionBinding(answer, options) {
  if (!Array.isArray(options) || options.length === 0) {
    throw new Error("optionBinding: options が必要");
  }
  if (typeof answer !== "string" || !options.includes(answer)) {
    throw new Error(`optionBinding: 未知の選択肢ID: ${String(answer)}`);
  }
  return answer;
}

/**
 * branch で実行する分岐のステップ列を返す。選ばれた分岐だけが対象になる。
 */
export function branchSteps(step, selectedOptionId) {
  if (!step || step.op !== "branch" || !step.cases || typeof step.cases !== "object") {
    throw new Error("branchSteps: branch ステップが必要");
  }
  if (Object.hasOwn(step.cases, selectedOptionId)) {
    return step.cases[selectedOptionId];
  }
  if (Array.isArray(step.defaultSteps)) {
    return step.defaultSteps;
  }
  throw new Error(`branchSteps: 未知の選択肢ID: ${String(selectedOptionId)}`);
}

/**
 * pendingSelection への回答を検証する。
 * candidateIds を渡した場合は、回答が候補の部分集合であることも確認する。
 */
export function validateSelectionAnswer(pendingSelection, answerIds, candidateIds) {
  const errors = [];
  if (!pendingSelection) {
    return { ok: false, errors: ["選択待ちが存在しない"] };
  }
  if (!Array.isArray(answerIds)) {
    return { ok: false, errors: ["回答は配列でなければならない"] };
  }
  if (new Set(answerIds).size !== answerIds.length) {
    errors.push("回答に重複がある");
  }
  if (candidateIds !== undefined) {
    const candidateSet = new Set(candidateIds);
    for (const id of answerIds) {
      if (!candidateSet.has(id)) {
        errors.push(`候補にない回答: ${String(id)}`);
      }
    }
  }
  if (answerIds.length < pendingSelection.min) {
    errors.push(
      `${pendingSelection.min}件以上の選択が必須（回答は${answerIds.length}件）。0件回答は拒否される`,
    );
  }
  if (answerIds.length > pendingSelection.max) {
    errors.push(`選択は${pendingSelection.max}件まで（回答は${answerIds.length}件）`);
  }
  return { ok: errors.length === 0, errors };
}
