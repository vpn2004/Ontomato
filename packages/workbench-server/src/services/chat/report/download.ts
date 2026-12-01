import { getCheckpointer } from "../../../infrastructure/connection";
import { HttpError } from "../../../utils/errors";
import { readReportCheckpoint } from "./store";
import { blockingPresentationIssues } from "./presentation";

export async function getReportEvidenceDownload(threadId: string, requestSeq: number, userId: string, domainId: string) {
  if (!Number.isSafeInteger(requestSeq) || requestSeq < 0) throw new HttpError(400, "Invalid report request sequence");
  const checkpointer = getCheckpointer();
  if (!checkpointer) throw new HttpError(503, "Checkpoint service unavailable");
  await checkpointer.verifyThreadAccess(threadId, userId, domainId);
  const saved = await readReportCheckpoint(threadId, requestSeq);
  if (!saved) throw new HttpError(404, "Saved report evidence not found");
  const issues = blockingPresentationIssues(saved.report, saved.evidence);
  const withheld = issues.length > 0;
  let review = saved.review;
  if (withheld) {
    review = { passed: false, issues: [...new Set([...(review?.issues ?? []), ...issues])] };
  } else if (review?.memory?.final && blockingPresentationIssues(review.memory.final.report, saved.evidence).length) {
    // Recovery memory can hold a prior, rejected submission even when the current draft is qualified.
    review = { passed: review.passed, issues: review.issues };
  }
  return {
    fileName: `report-evidence-${requestSeq}.json`, contentType: "application/json; charset=utf-8",
    body: JSON.stringify({ formatVersion: 1, phase: withheld && saved.phase === "completed" ? "partial" : saved.phase,
      contract: saved.contract, evidence: saved.evidence, statistics: saved.statistics, report: withheld ? undefined : saved.report, review }, null, 2),
  };
}
