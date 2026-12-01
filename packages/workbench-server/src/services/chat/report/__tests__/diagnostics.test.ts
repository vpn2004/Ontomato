import { describe, expect, it } from "vitest";
import { createModelObservation } from "../../../../logging/report-diagnostics";

describe("report model observations", () => {
  it("distinguishes transport attempts, first meaningful output and a timeout before completion", async () => {
    const rows: Array<Record<string, unknown>> = [];
    let ms = 0;
    const call = createModelObservation({ agentName: "report-scope-reviewer", agentRunId: "run" }, 250, 9, row => rows.push(row), () => ms);
    const send = call.wrapFetch(async () => new Response(null, { status: ms === 5 ? 429 : 200 }));
    ms = 5;
    await send("https://private.invalid/credential", { body: "secret" });
    ms = 20;
    await send("https://private.invalid/credential");
    ms = 60;
    call.output("tool");
    ms = 90;
    call.output("text");
    ms = 250;
    call.end("timeout");
    call.end("success");
    expect(rows.map(r => r.event)).toEqual(["model.start", "http.end", "http.end", "model.end"]);
    expect(rows[3]).toMatchObject({ durationMs: 250, attempts: 2, firstOutputMs: 60, firstOutputKind: "tool", outcome: "timeout" });
    expect(rows[1]).toMatchObject({ attempt: 1, status: 429 });
    expect(new Set(rows.map(r => r.callId)).size).toBe(1);
    expect(JSON.stringify(rows)).not.toMatch(/private.invalid|credential|secret/);
  });

  it("preserves the network error when the diagnostic sink fails", async () => {
    const failure = new Error("test network failure");
    const call = createModelObservation({ agentName: "report-reviewer", agentRunId: "run" }, 10, 0, () => { throw new Error("sink failed"); });
    const send = call.wrapFetch(async () => { throw failure; });
    await expect(send("https://test.invalid")).rejects.toBe(failure);
    expect(() => call.end("error")).not.toThrow();
  });
});
