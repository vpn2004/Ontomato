import { createLogger } from "./logger";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const logger = createLogger("query-timing");
const stageContext = new AsyncLocalStorage<string>();
function record(message: string, data: Record<string, unknown>) {
  try { logger.info(message, data); } catch { /* Observation cannot change execution. */ }
}
export type StageOutcome = "completed" | "failed" | "cancelled" | "empty" | "fallback";
export interface StageTiming {
  spanId: string;
  parentSpanId?: string;
  stage: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  outcome: StageOutcome;
}

// Wall-clock timestamps support persistence; a monotonic clock measures elapsed time.
export function startStage(stage: string, metadata: Record<string, unknown> = {}) {
  return createStage(stage, metadata).finish;
}

function createStage(stage: string, metadata: Record<string, unknown> = {}) {
  const spanId = randomUUID();
  const parentSpanId = stageContext.getStore();
  const startedAt = Date.now();
  const started = performance.now();
  let result: StageTiming | undefined;
  record("query stage started", { ...metadata, stage, spanId, parentSpanId, startedAt });
  const finish = (outcome: StageOutcome = "completed", details: Record<string, unknown> = {}) => {
    if (result) return result;
    result = {
      stage, spanId, parentSpanId, startedAt, endedAt: Date.now(),
      durationMs: Math.max(0, Math.round(performance.now() - started)), outcome,
    };
    record("query stage completed", { ...metadata, ...details, ...result });
    return result;
  };
  return { spanId, finish };
}

export async function measureStage<T>(
  stage: string,
  operation: () => Promise<T>,
  options: {
    signal?: AbortSignal;
    metadata?: Record<string, unknown>;
    classify?: (value: T) => StageOutcome;
    onFinish?: (timing: StageTiming) => void;
  } = {}
): Promise<T> {
  const { spanId, finish } = createStage(stage, options.metadata);
  let outcome: StageOutcome = "failed";
  try {
    const value = await stageContext.run(spanId, operation);
    outcome = options.signal?.aborted ? "cancelled" : options.classify?.(value) ?? "completed";
    return value;
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      outcome = "cancelled";
    }
    throw error;
  } finally {
    const timing = finish(outcome);
    // An observation callback must never replace a result or the original exception.
    try { options.onFinish?.(timing); } catch { /* Observation only. */ }
  }
}
