import { describe, it, expect } from "vitest";
import { validateHighRiskAssertions, type HighRiskAssertion } from "../assertions";
import { createReportEvidence } from "../evidence";

const time = "2026-11-27T09:00:00+08:00";
const observed = { product_sn: "SN-1", observed_physical_location: "厂内", observed_at: time };
const disposal = { product_sn: "SN-1", executed_action: "scrapped", executed_at: time };
const zh = `截至 ${time}，SN-1 盘点时位于厂内。`;
const en = `The execution receipt records that SN-1 was scrapped at ${time}.`;
function assess(markdown: string, rows: Record<string, unknown>[], proof?: Partial<HighRiskAssertion>, action = false) {
  const evidence = createReportEvidence({ queryRunId: "test", completed: true,
    datasets: [{ id: "dataset", name: "sample", description: "", columns: [], data: rows }] });
  const assertions: HighRiskAssertion[] = proof ? [{
    id: "proof1", quote: markdown, subjectId: "SN-1", datasetId: evidence.datasets[0]!.id, row: 0,
    kind: action ? "action_execution" : "physical_location", subjectField: "product_sn",
    valueField: action ? "executed_action" : "observed_physical_location", timeField: action ? "executed_at" : "observed_at", ...proof,
  }] : [];
  return validateHighRiskAssertions({ markdown, assertions, evidence });
}

describe("evidence-bound report sentence checks", () => {
  it.each([
    "The inventory query completed successfully. The supplier onboarding process was completed.",
    "SN-1 的产品状态为已报废，实物处置待核实。",
    "无证据表明 SN-1 仍在厂内。若确认在厂内，再执行冻结。",
    "The review could not confirm whether SN-1 is still at the plant.",
    "## 七、处置建议与后续管控措施（均为建议，不代表已执行）",
    "原料批次 BX-4590 仍在厂内。",
    "三件产品涉及 BX-4590，该批次已隔离于隔离区，产品位置待核实。",
    "完成前不得表述为召回已完成。",
    "产品实物位置不得按批次 BX-4590 推定。",
    "不得按批次推定产品的位置。",
    "No records show that SN-1 was scrapped.",
    "目前无法确认 SN-1 仍在厂内。",
    "执行回执显示，后台任务已完成。",
    "SN-1 在厂内的说法尚无证据。",
    "SN-1 是否已报废且已召回，均需核实。",
    "没有证据证明产品仍在厂内。",
    "无法断定 SN-1 已报废。",
    "未证实其不在厂内。",
    "尚未取得 SN-1 已完成报废的执行凭证。",
    "SN-1 是否尚未完成报废，有待核实。",
    "无法确认 SN-1 在厂内且 SN-2 仍在厂内。",
    "这个空结果不是「已报废」的证明，也不是「未报废」的证明。",
    "在此之前，不应把该产品标记为已报废或已处置完毕。",
    "上述建议中的任何‘继续隔离/继续封存’类措施，需先确认此前是否已有生效的隔离决定；现有证据未见隔离记录，故不予假定。",
  ])("keeps administrative and conditional statements: %s", markdown => {
    expect(assess(markdown, [observed])).toEqual([]);
  });
  it.each([
    "| R2 厂内待检 | SN-1、SN-UNKNOWN | 待检 | 仍在厂内 | 冻结并复检 |",
    "建议三台产品继续隔离。", "SN-1 was scrapped.", "SN-1 has already been quarantined.",
    "确认在厂后再复检，但 SN-1 仍在厂内。", "SN-1（待检）目前**在厂内**。",
    "SN-1 的产品状态为待检，因此仍在厂内。", "SN-1 的产品状态为已报废且已召回。",
    "SN-1 当前仍在隔离区。", "## R4 已报废\n| 产品 | SN-1 |",
    "SN-1 位置按批次推定位于隔离区，仍待现场核实。",
    "SN-1 实物位置按批次推定待现场确认。",
    "故三件的位置仅由批次 BX-4590 关联推定，属待验证事项。",
    "取得逐件确认前，位置仅按批次 BX-4590 推定，不作为放行或转序依据。",
    "不能认定 SN-1 已隔离，但 SN-2 已隔离。",
    "SN-1 是否已隔离有待核实而 SN-2 已隔离。",
    "No evidence that SN-1 was scrapped whereas SN-2 was scrapped.",
    "SN-1 不在厂内。",
    "SN-1 尚未完成报废。",
    "SN-1 是否在厂内尚未知；但 SN-2 仍在厂内。",
    "回执写着“SN-1 已完成报废”。",
    "未取得回执，所以 SN-1 尚未完成报废。",
    "该产品已报废的证明见附件。",
  ])("requires proof for explicit or presupposed facts: %s", markdown => {
    expect(assess(markdown, [observed])).not.toEqual([]);
  });

  it("accepts each complete standalone observation in either language and inside a table", () => {
    expect(assess(zh, [observed], {})).toEqual([]);
    const sentence = `At ${time}, SN-1 was observed at Factory A.`;
    expect(assess(`| SN-1 | ${sentence} |\n`, [{ ...observed, observed_physical_location: "Factory A" }], { quote: sentence })).toEqual([]);
    expect(assess("截至 2026-11-27，SN-1 盘点时位于厂内。", [observed], {})).toEqual([]);
  });
  it("requires proof for arbitrary recorded places in the supported form too", () => {
    expect(assess(`At ${time}, SN-1 was observed at Warehouse 8.`, [observed])).not.toEqual([]);
  });
  it.each([
    [zh, { ...observed, product_sn: "SN-12" }, {}],
    [zh, { batch_no: "SN-1", observed_physical_location: "厂内", observed_at: time }, { subjectField: "batch_no" }],
    [zh, { ...observed, observed_at: "2026-11-27" }, {}],
    [zh.replace("09:00", "19:00"), observed, {}],
    [zh.replace("厂内", "厂外"), observed, {}],
    [zh.replace("SN-1 ", "SN-1、SN-FAKE "), observed, {}],
    [zh.replace("厂内。", "厂内且已报废。"), observed, {}],
    [zh + "SN-100 仍在厂内。", observed, { quote: zh }],
    ["SN-FAKE 与" + zh, observed, { quote: zh }],
    [zh, { ...observed, location: "厂内" }, { valueField: "location" }],
    [zh, { ...observed, observed_physical_location: "厂内。三台均已报废" }, {}],
    [zh.replace(time, "2026-02-31"), { ...observed, observed_at: "2026-02-31" }, {}],
  ] as const)("rejects borrowed or mismatched support %s", (sentence, row, proof) => {
    expect(assess(sentence, [row], proof)).not.toEqual([]);
  });
  it("rejects conflicting observations of the same product, including equivalent UTC timestamps", () => {
    const conflict = { ...observed, observed_physical_location: "厂外", observed_at: "2026-11-27T01:00:00Z" };
    expect(assess(zh, [observed, conflict], {})).not.toEqual([]);
    expect(assess(zh, [observed, { ...conflict, product_sn: "SN-2" }], {})).toEqual([]);
  });
  it("rejects ambiguous day-only summaries, preserves exact historical observation", () => {
    const later = { ...observed, observed_physical_location: "厂外", observed_at: "2026-11-27T10:00:00+08:00" };
    expect(assess(zh, [observed, later], {})).toEqual([]);
    expect(assess(zh.replace(time, "2026-11-27"), [observed, later], {})).not.toEqual([]);
  });
  it.each(["隔离", "报废", "销毁", "召回"])("supports completed execution for the specific action %s", action => {
    const sentence = `执行回执显示，SN-1 于 ${time} 已完成${action}。`;
    expect(assess(sentence, [{ ...disposal, executed_action: "已" + action }], {}, true)).toEqual([]);
  });
  it("distinguishes action type, polarity, execution time, ledger status and scope", () => {
    expect(assess(en, [disposal], {}, true)).toEqual([]);
    for (const executed_action of ["recalled", "not scrapped", "cancelled", "planned", "completed", false]) {
      expect(assess(en, [{ ...disposal, executed_action }], {}, true)).not.toEqual([]);
    }
    expect(assess(en, [{ ...disposal, decision_type: "scrapped", decision_time: time }], { valueField: "decision_type", timeField: "decision_time" }, true)).not.toEqual([]);
    expect(assess(en, [disposal, { ...disposal, executed_action: "not scrapped" }], {}, true)).not.toEqual([]);
  });
});
