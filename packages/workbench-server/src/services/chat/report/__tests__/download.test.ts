import { beforeEach, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ access: vi.fn(), read: vi.fn() }));
vi.mock("../../../../infrastructure/connection", () => ({ getCheckpointer: () => ({ verifyThreadAccess: io.access }) }));
vi.mock("../store", () => ({ readReportCheckpoint: io.read }));
import { getReportEvidenceDownload } from "../download";
beforeEach(() => { vi.resetAllMocks(); });
it("downloads saved evidence with table boundaries, empty results, query provenance and verification status", async () => {
  const saved = { phase: "partial", contract: { originalQuestion: "All related objects" },
    evidence: { datasets: [{ id: "original", data: [{ quantity: 12 }] }, { id: "extra", data: [], program: "query()" }] },
    statistics: [{ id: "count", value: 1 }], review: { passed: false, issues: ["Scope incomplete"] } };
  io.read.mockResolvedValue(saved);
  const result = await getReportEvidenceDownload("thread", 0, "user", "domain");
  expect(io.access).toHaveBeenCalledWith("thread", "user", "domain");
  expect(JSON.parse(result.body)).toMatchObject(saved);
  expect(result.fileName).toMatch(/\.json$/);
  expect(result.contentType).toContain("application/json");
});
it("rejects revoked access before reading evidence", async () => {
  io.access.mockRejectedValue(new Error("Denied"));
  await expect(getReportEvidenceDownload("thread", 0, "other", "domain")).rejects.toThrow("Denied");
  expect(io.read).not.toHaveBeenCalled();
});
it.each(["partial", "completed"])("withholds an unsupported location in a %s checkpoint and in its recovery memory", async (phase) => {
  const report = { markdown: "SN-1 仍在厂内。" };
  const saved = { phase, contract: { originalQuestion: "Inspection" },
    evidence: { datasets: [{ id: "inspection", fields: ["product_sn", "status"], data: [{ product_sn: "SN-1", status: "待检" }] }] },
    statistics: [], report, review: { passed: phase === "completed", issues: [], memory: { final: { report } } } };
  io.read.mockResolvedValue(saved);
  const { body } = await getReportEvidenceDownload("thread", 0, "user", "domain");
  const packet = JSON.parse(body);
  expect(packet).toMatchObject({ phase: "partial", evidence: saved.evidence, review: { passed: false } });
  expect(packet.report).toBeUndefined();
  expect(packet.review.memory?.final?.report).toBeUndefined();
  expect(saved.report).toEqual(report);
});
it("exports a qualified partial draft while withholding a different unsafe draft in its recovery memory", async () => {
  const report = { markdown: "SN-1 状态为待检，位置待核实。" };
  const saved = { phase: "partial", contract: { originalQuestion: "Inspection" }, evidence: { datasets: [] }, statistics: [],
    report, review: { passed: false, issues: ["Verification unfinished"], memory: { final: { report: { markdown: "SN-1 仍在厂内。" } } } } };
  io.read.mockResolvedValue(saved);
  const { body } = await getReportEvidenceDownload("thread", 0, "user", "domain");
  expect(JSON.parse(body)).toMatchObject({ phase: "partial", report, review: { passed: false } });
  expect(body).not.toContain("仍在厂内");
});
it("does not invent a successful download for invalid or missing evidence", async () => {
  await expect(getReportEvidenceDownload("thread", NaN, "user", "domain")).rejects.toThrow();
  expect(io.read).not.toHaveBeenCalled();
  await expect(getReportEvidenceDownload("thread", 0, "user", "domain")).rejects.toThrow("not found");
});
