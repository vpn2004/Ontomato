import { afterEach, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({ run: undefined as unknown as (signal: AbortSignal) => AsyncGenerator<unknown>, options: {} as any, rows: [] as any[] }));
vi.mock("@langchain/openai", () => ({ ChatOpenAI: class {
  constructor(options: unknown) { io.options = options; }
  stream(_messages: unknown, { signal }: { signal: AbortSignal }) { return io.run(signal); }
} }));
vi.mock("../../../utils/langchain-token-counter", () => ({ useApproximateTokenCounter: (model: unknown) => model }));
vi.mock("../../../logging/logger", () => ({ createLogger: () => ({ info: (_m: string, row: unknown) => io.rows.push(row), error: vi.fn() }) }));
vi.mock("../../../logging/llm-logger", () => ({ startLlmLog: () => ({ successFromChunks: vi.fn(), fail: vi.fn(), cancel: vi.fn() }) }));
import { streamChatCompletion } from "../llm-stream";
afterEach(() => { io.rows.length = 0; vi.restoreAllMocks(); });
const config = { baseUrl: "http://model", apiKey: "private", modelName: "test", timeoutMs: 1000,
  llmLog: { agentName: "report-reviewer", agentRunId: "run" } };
async function finish(stream: ReturnType<typeof streamChatCompletion>) {
  let next = await stream.next(); while (!next.done) next = await stream.next(); return next.value;
}
it("records successful model and transport boundaries without response text", async () => {
  const transport = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));
  io.run = async function* () {
    await io.options.configuration.fetch("https://private.invalid", { body: "private body" });
    yield { content: "private answer", usage_metadata: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } };
  };
  expect((await finish(streamChatCompletion(config, "private prompt", [], []))).stopReason).toBe("stop");
  expect(transport).toHaveBeenCalledTimes(1);
  expect(io.rows.filter(r => r.event === "model.end")).toEqual([expect.objectContaining({ outcome: "success", attempts: 1, inputTokens: 20, outputTokens: 5, firstOutputKind: "text" })]);
  expect(JSON.stringify(io.rows)).not.toContain("private");
});
it("marks silent provider stream closure after cancellation as cancelled", async () => {
  const abort = new AbortController();
  io.run = async function* () { abort.abort(new Error("cancel")); yield { content: "" }; };
  const result = await finish(streamChatCompletion(config, "review", [], [], abort.signal));
  expect(result.stopReason).toBe("aborted");
  expect(io.rows.find(r => r.event === "model.end")?.outcome).toBe("cancelled");
});
it("keeps silent provider closure after its deadline distinct from cancellation", async () => {
  io.run = async function* (signal) {
    await new Promise<void>(resolve => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    yield { content: "" };
  };
  const result = await finish(streamChatCompletion({ ...config, timeoutMs: 25 }, "review", [], []));
  expect(result.stopReason).toBe("error");
  expect(result.timedOut).toBe(true);
  expect(io.rows.filter(r => r.event === "model.end")).toEqual([expect.objectContaining({ outcome: "timeout" })]);
});
it("closes observations when the consumer stops reading early", async () => {
  io.run = async function* () { yield { content: "first" }; yield { content: "later" }; };
  const stream = streamChatCompletion(config, "review", [], []);
  await stream.next(); await stream.return(undefined as never);
  expect(io.rows.filter(r => r.event === "model.end")).toEqual([expect.objectContaining({ outcome: "cancelled" })]);
});
