import { validateHighRiskAssertions } from "./assertions";
import type { ReportSubmission } from "./contract";
import type { ReportEvidence } from "./evidence";

/** Recheck the actual draft, including drafts saved by an older verification policy. */
export function blockingPresentationIssues(report: ReportSubmission | undefined, evidence: ReportEvidence): string[] {
  if (!report) return [];
  return validateHighRiskAssertions({ markdown: report.markdown, assertions: report.highRiskAssertions ?? [], evidence });
}

export function savedEvidenceNotice(count: number, locale?: string): string {
  return locale?.startsWith("zh")
    ? `本次调查已保存 ${count} 张查询结果表。可以下载证据逐项核对，或选择“继续整理已保存证据”恢复报告。`
    : `The investigation saved ${count} result tables. Download the evidence for inspection or resume the report from the saved evidence.`;
}
