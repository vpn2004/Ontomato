import type { ReportEvidence } from "./evidence";

export type HighRiskAssertion = {
  id: string;
  kind: "physical_location" | "action_execution";
  quote: string;
  subjectId: string;
  datasetId: string;
  row: number;
  subjectField: string;
  valueField: string;
  timeField: string;
};

type Kind = HighRiskAssertion["kind"];
type RecordRow = Record<string, unknown>;
const subjects = ["product_sn", "product_serial_number", "product_serial_no"];
const fields = {
  physical_location: { value: ["observed_physical_location", "physical_location"], time: ["observed_at", "stocktake_at"] },
  action_execution: { value: ["executed_action"], time: ["executed_at"] },
};
const actions = {
  scrapped: "报废", destroyed: "销毁", recalled: "召回", quarantined: "隔离",
} as const;

function completedAction(value: string) {
  return Object.entries(actions).find(([en, zh]) => [en, `已${zh}`, `已完成${zh}`].includes(value.toLowerCase()));
}

function validEventTime(value: string) {
  // Never normalize an impossible date or assign a time zone to a local clock reading.
  if (!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.test(value)) return false;
  const day = value.slice(0, 10);
  const utc = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(+utc) && utc.toISOString().slice(0, 10) === day && Number.isFinite(Date.parse(value));
}

function validLocation(value: string) {
  // Facility labels are data. Do not allow them to inject clauses or another Markdown fragment.
  return value.length <= 100 && /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} _-]*$/u.test(value) &&
    !/(?:未知|不详|待核|未确认|尚未|不能|且已|已报废|已召回|已隔离|\b(?:unknown|not|and|or|unconfirmed|pending)\b)/iu.test(value);
}

function render(kind: Kind, subject: string, time: string, value: string): string[] {
  if (kind === "physical_location" && validLocation(value)) {
    return [`截至 ${time}，${subject} 盘点时位于${value}。`, `At ${time}, ${subject} was observed at ${value}.`];
  }
  const action = kind === "action_execution" && completedAction(value);
  return action ? [`执行回执显示，${subject} 于 ${time} 已完成${action[1]}。`,
    `The execution receipt records that ${subject} was ${action[0]} at ${time}.`] : [];
}

// An explicit denial, pending receipt or reversed/cancelled action cannot prove completion.
function hasContraryExecutionStatus(row: RecordRow) {
  return ["execution_status", "executed", "is_executed"].some(field => {
    if (!Object.hasOwn(row, field)) return false;
    const value = row[field];
    return value !== true && !(typeof value === "string" &&
      /^(?:executed|completed|succeeded|success|done|已执行|执行成功|已完成|完成)$/i.test(value));
  });
}

function fieldValues(row: RecordRow, names: string[]): string[] {
  return [...new Set(names.map(name => row[name]).filter((value): value is string => typeof value === "string" && value.length > 0))];
}

function timeKeys(time: string) {
  return [`day:${time.slice(0, 10)}`, time.length === 10 ? `undated:${time}` : `instant:${Date.parse(time)}`];
}

// Index conflicts once across the saved evidence, including records from other datasets.
function evidenceIndex(evidence: ReportEvidence) {
  const conflicts = new Map<string, Set<string>>();
  for (const dataset of evidence.datasets) {
    for (const row of dataset.data) {
      const ids = fieldValues(row, subjects);
      if (!ids.length) continue;
      for (const kind of ["physical_location", "action_execution"] as const) {
        const values = fieldValues(row, fields[kind].value);
        if (!values.length) continue;
        const times = fieldValues(row, fields[kind].time).filter(validEventTime);
        for (const time of times) for (const key of timeKeys(time)) for (const subject of ids) {
          const ref = JSON.stringify([kind, subject, key]);
          const known = conflicts.get(ref) ?? new Set<string>();
          if (ids.length > 1 || times.length > 1 || (kind === "action_execution" && hasContraryExecutionStatus(row))) known.add("");
          for (const value of values) known.add(kind === "physical_location" ? value : (completedAction(value)?.[0] ?? ""));
          conflicts.set(ref, known);
        }
      }
    }
  }
  return conflicts;
}

function proofIssue(assertion: HighRiskAssertion, dataset: ReportEvidence["datasets"][number] | undefined,
  units: Set<string>, conflicts: Map<string, Set<string>>) {
  const { kind, subjectId, subjectField, valueField, timeField, quote } = assertion;
  const row = dataset?.data[assertion.row];
  if (!dataset?.sourceComplete || dataset.truncated || !row) return "cite a complete, untruncated evidence row";
  if (!subjects.includes(subjectField) || row[subjectField] !== subjectId || !/^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,127}$/u.test(subjectId)) return "cite the exact product identity in that row";
  if (!fields[kind].value.includes(valueField) || !fields[kind].time.includes(timeField)) return "use a matching physical observation or execution receipt and its event time";
  const value = row[valueField], time = row[timeField];
  if (typeof value !== "string" || typeof time !== "string" || !validEventTime(time)) return "cite a valid observed value and ISO event date or timestamp";
  if (!units.has(quote)) return "quote one entire standalone sentence or table cell naming a single product";
  const examples = render(kind, subjectId, time, value);
  if (!examples.length) return "cite a physical observation or a successfully completed action with an unambiguous value";
  const statedTime = examples.includes(quote) ? time : render(kind, subjectId, time.slice(0, 10), value).includes(quote) ? time.slice(0, 10) : undefined;
  if (!statedTime) return `use the exact observation/receipt sentence for this product, value and event time, e.g. ${examples.join(" / ")}`;
  const keys = statedTime.length === 10 ? [timeKeys(statedTime)[0]!] : [timeKeys(statedTime)[1]!, `undated:${statedTime.slice(0, 10)}`];
  const supported = kind === "physical_location" ? value : completedAction(value)?.[0];
  for (const key of keys) {
    // Different actions may occur at the same instant. An unknown or contrary execution on that instant is ambiguous.
    const known = conflicts.get(JSON.stringify([kind, subjectId, key]));
    if (known && (known.has("") || (kind === "physical_location" && (known.size > 1 || !known.has(supported!))))) {
      return "the cited product has ambiguous or conflicting records for the stated time";
    }
  }
  return undefined;
}

function sentences(markdown: string) {
  // Preserve ISO fractional seconds and dotted serials within sentences; table cells and headings are independently checked.
  return markdown.split(/(?<=[。！？!?])|(?<=\.)(?=\s|$)|[\n|]+/u)
    .map(text => text.trim().replace(/^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, "").trim()).filter(Boolean);
}

const productContext = /(?:产品|成品|整机|设备序列号|三台|\d+台|\bSN[-_:][\w-]+|\b(?:products?|units?|serial\s+numbers?)\b)/iu;
const batchSubject = /^(?:(?:其实|而)?(?:该|此|原料|来料|物料)?批次|(?:the\s+)?(?:material\s+)?batch\b)/iu;
const location = /(?:位置|库位)(?:仅|暂)?(?:按|由|依据|根据)批次(?:号)?(?:\s+[a-z\d][a-z\d_-]*\s*)?(?:位置|状态|关联)?(?:推定|推断)|厂内待检|(?:仍|目前|当前)?(?:在|位于)(?:厂内|厂区内|隔离区)|\b(?:is|are|was|were|remain|remains|still|currently)\s+(?:(?:still|currently)\s+)?(?:at|in|inside)\s+(?:the\s+)?(?:factory|plant)\b/iu;
const execution = /(?:尚未|并未|未曾)完成(?:报废|隔离|召回|销毁)|(?:继续|维持)(?:实物)?隔离|(?:已(?:经)?(?:完成|执行)?(?:实物)?|仍(?:被|处于))(?:报废|销毁|召回|隔离)|(?:报废|销毁|召回|隔离)(?:已)?(?:执行完毕|完成)|\b(?:(?:was|were|is|are|been|remain|remains|continue[sd]?)\s+(?:(?:already|still|physically|to\s+be)\s+)?(?:scrapped|disposed(?:\s+of)?|destroyed|recalled|quarantined|isolated)|(?:maintain|continue)\s+(?:the\s+)?(?:quarantine|isolation))\b/iu;
const unasserted = /(?:无法(?:证实|确认|核实|断定)|若|如果|如能|一旦|是否|不能(?:据此)?(?:认定|证明)|(?:无|没有)(?:直接)?证据(?:表明|证明)|不得(?:表述|认定|写)(?:为|成)|不(?:应|得)(?:把|将)[^，。；]{0,24}(?:标记|认定|写)(?:为|成)|尚?(?:未|待)(?:证实|确认|核实)|确认.{0,24}(?:之后|后再|后方可)|\b(?:if|whether|no\s+evidence\s+that|no\s+(?:records?|receipts?)\s+(?:show|shows|prove|proves)(?:\s+that)?|cannot\s+confirm)\b)/iu;
const ledger = /(?:(?:产品|记录|系统|台账|档案|装配)?状态(?:字段|记录)?(?:为|是|显示|[:：=])\s*[“「"]?已(?:报废|隔离|召回|销毁)[”」"]?|\b(?:recorded\s+)?status\s*(?:is|was|=|:)\s*["']?(?:scrapped|quarantined|recalled|destroyed)["']?)/giu;

function uncoveredKind(sentence: string, hasProductEvidence: boolean): Kind | undefined {
  const plain = sentence.replace(/(?:\*\*|__|`)/g, "");
  // Mark the bounded sentence grammar even when the raw location is not a familiar facility name.
  if (/^截至 .+，.+ 盘点时位于|^At .+, .+ was observed at /u.test(plain)) return "physical_location";
  if (/^执行回执显示，.+ 于 .+ 已完成(?:隔离|销毁|召回|报废)。$|^The execution receipt records that .+ was (?:scrapped|quarantined|destroyed|recalled) at .+\.$/u.test(plain)) return "action_execution";
  if (!productContext.test(plain) && !hasProductEvidence) return;
  // This construction quotes proposed measures and explicitly requires prior verification.
  const scoped = plain.replace(/(?:建议|方案)中的(?:任何|所有)?[‘“「][^’”」]{1,48}[’”」]类措施(?=，(?:需|应)先(?:确认|核实))/gu, "措施");
  for (const clause of scoped.split(/[；;，,]|但是?|然而|而(?=\s*(?:SN[-_:]|产品|成品))|\b(?:but|whereas|however)\b/iu)) {
    if (batchSubject.test(clause.trim()) && !productContext.test(clause)) continue;
    // Remove only the literal recorded-status statement; a second assertion in the clause still needs support.
    const words = clause.replace(ledger, "")
      .replace(/(?:尚未|并未|未)(?:取得|查到|找到)(?:[^，。；且]{0,64}?)(?:回执|凭证|记录)/gu, "")
      .replace(/(?:并非|不是)[「“‘][^」”’]{1,16}[」”’]的(?:证据|证明)/gu, "");
    for (const [kind, pattern] of [["physical_location", location], ["action_execution", execution]] as const) {
      const hit = pattern.exec(words);
      if (!hit) continue;
      // Keep qualifications local to this clause and the matched predicate.
      if (unasserted.test(words.slice(0, hit.index + hit[0].length)) ||
        /^(?:(?:的说法)?(?:尚无证据|有待核实|尚?待核实|尚?未(?:确认|证实))|后(?:再|方可)|\s+is\s+unconfirmed)/iu.test(words.slice(hit.index + hit[0].length))) continue;
      return kind;
    }
  }
}

/** Binding covers closed sentences. Free narrative receives additional, deliberately scoped product-language checks. */
export function validateHighRiskAssertions(input: {
  markdown: string;
  assertions: HighRiskAssertion[];
  evidence: ReportEvidence;
}): string[] {
  const { markdown, assertions, evidence } = input;
  const units = new Set(sentences(markdown));
  const datasets = new Map(evidence.datasets.map(d => [d.id, d]));
  const productEvidence = evidence.datasets.some(d => d.fields.some(f => subjects.includes(f)));
  const conflicts = assertions.length ? evidenceIndex(evidence) : new Map<string, Set<string>>();
  const issues = new Set<string>(), verified = new Set<string>(), ids = new Set<string>();
  for (const a of assertions) {
    if (ids.has(a.id)) issues.add(`Duplicate high-risk assertion ID: ${a.id}.`);
    ids.add(a.id);
    const issue = proofIssue(a, datasets.get(a.datasetId), units, conflicts);
    if (issue) issues.add(`High-risk assertion ${a.id}: ${issue}.`);
    else verified.add(a.quote);
  }
  for (const sentence of units) {
    if (verified.has(sentence)) continue;
    const kind = uncoveredKind(sentence, productEvidence);
    if (kind) issues.add(`High-risk ${kind.replaceAll("_", " ")} statement “${sentence.slice(0, 140)}” needs a per-product observation or action receipt. Use one evidence-bound sentence per product. With only a batch location, say the product location needs verification and remove any inferred product location.`);
  }
  return [...issues];
}
