import { randomUUID } from "node:crypto";
import { createLogger } from "./logger";

const log = createLogger("report-diagnostics");
type Sink = (row: Record<string, unknown>) => void;
const write: Sink = row => log.info("report observation", row);

export interface ReportStateObservation {
  event: "checkpoint" | "scope.check" | "report.check" | "collection";
  agentRunId: string;
  evidenceVersion: string;
  phase?: string;
  stopCause?: "cancelled" | "budget" | "model_timeout" | "error";
  datasets: number;
  rows: number;
  statistics: number;
  sourceComplete: boolean;
  cacheHit?: boolean;
  issueCount?: number;
  passed?: boolean;
  repeated?: boolean;
  reportChars?: number;
  elapsedMs?: number;
  collectionMs?: number;
  reasoningMs?: number;
  remainingReasoningMs?: number;
  remainingTotalMs?: number;
}

export function recordReportState(state: ReportStateObservation) {
  try { write({ ...state }); } catch { /* Observation cannot change execution. */ }
}

export function createModelObservation(identity: { agentName: string; agentRunId: string }, timeoutMs: number, messages: number,
  sink: Sink = write, now = () => performance.now()) {
  const callId = randomUUID();
  const start = now();
  let ended = false;
  let attempts = 0;
  let firstOutputMs: number | undefined;
  let firstOutputKind: string | undefined;
  const emit = (event: string, fields: Record<string, unknown>) => {
    try { sink({ event, callId, agentRunId: identity.agentRunId, agentName: identity.agentName, ...fields }); }
    catch { /* A diagnostic sink cannot change execution. */ }
  };
  emit("model.start", { timeoutMs, messages });
  return {
    wrapFetch(next: typeof fetch): typeof fetch {
      return async (input, init) => {
        const attempt = ++attempts;
        const sent = now();
        let status: number | undefined;
        try {
          const response = await next(input, init);
          status = response.status;
          return response;
        } finally {
          emit("http.end", { attempt, status, elapsedToHeadersOrErrorMs: Math.round(now() - sent),
            requestBytes: typeof init?.body === "string" ? Buffer.byteLength(init.body) : undefined });
        }
      };
    },
    output(kind: "text" | "thinking" | "tool") {
      if (firstOutputMs !== undefined) return;
      firstOutputMs = Math.round(now() - start);
      firstOutputKind = kind;
    },
    end(outcome: "success" | "error" | "timeout" | "cancelled", usage?: {input: number; output: number}) {
      if (ended) return;
      ended = true;
      emit("model.end", { outcome, durationMs: Math.round(now() - start), attempts, firstOutputMs, firstOutputKind,
        inputTokens: usage?.input, outputTokens: usage?.output });
    },
  };
}

interface ToolObservationEvent {
  type: string;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  result?: { content: Array<{ text: string }> };
}

export function observeReportTools(agentName: string, agentRunId: string, names: string[]) {
  const active = new Map<string, number>();
  return (event: ToolObservationEvent) => {
    if (event.type !== "tool_execution_start" && event.type !== "tool_execution_end") return;
    if (!event.toolName || !event.toolCallId) return;
    const tool = names.includes(event.toolName) ? event.toolName : "unknown";
    const id = event.toolCallId;
    if (event.type === "tool_execution_start") active.set(id, performance.now());
    const start = active.get(id);
    try {
      write({ event: event.type, agentName, agentRunId, tool, toolCallId: id,
        ...(event.type === "tool_execution_end" ? {
          durationMs: start === undefined ? undefined : Math.round(performance.now() - start),
          isError: event.isError, outputBytes: event.result?.content.reduce((n, block) => n + Buffer.byteLength(block.text), 0),
        } : {}) });
    } catch { /* Observation cannot change tool results. */ }
    finally { if (event.type === "tool_execution_end") active.delete(id); }
  };
}
