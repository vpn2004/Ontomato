import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeObservations } from './report-observations.mjs';

const row = (time, message, data, extra = {}) => ({ time: new Date(time).toISOString(), message, data, turnKey: 'turn.a.0', ...extra });
test('separates inclusive duration, interval union, unfinished calls and private payloads', () => {
  const rows = [
    row(1000, 'query stage started', { stage: 'report', spanId: 'p', startedAt: 1000 }),
    row(1100, 'query stage started', { stage: 'scope', spanId: 'c', parentSpanId: 'p', startedAt: 1100 }),
    row(1500, 'query stage completed', { stage: 'scope', spanId: 'c', parentSpanId: 'p', startedAt: 1100, endedAt: 1500, durationMs: 400, outcome: 'completed' }),
    row(2000, 'query stage completed', { stage: 'report', spanId: 'p', startedAt: 1000, endedAt: 2000, durationMs: 1000, outcome: 'completed' }),
    row(1200, 'report observation', { event: 'model.start', callId: 'a', agentName: 'report-reviewer', timeoutMs: 300 }),
    row(1300, 'report observation', { event: 'http.end', callId: 'a', status: 429, attempt: 1, elapsedToHeadersOrErrorMs: 100 }),
    row(1400, 'report observation', { event: 'model.end', callId: 'a', outcome: 'timeout', durationMs: 200, firstOutputMs: 120, attempts: 1, inputTokens: 100, outputTokens: 10 }),
    row(1600, 'report observation', { event: 'model.start', callId: 'b', agentName: 'report-investigator', timeoutMs: 300 }),
    row(1700, 'report observation', { event: 'checkpoint', datasets: 3, rows: 20, phase: 'drafting', body: 'secret business data' }),
    row(2100, 'private request body', { apiKey: 'secret' }),
    row(2500, 'query stage started', { stage: 'unrelated' }, { turnKey: 'turn.b.0' }),
  ];
  const report = summarizeObservations(rows, 'turn.a.0');
  assert.equal(report.stageUnionMs, 1000);
  assert.equal(report.stages.reduce((n, s) => n + s.durationMs, 0), 1400);
  assert.equal(report.models.length, 2);
  assert.equal(report.models.find(m => m.callId === 'b').outcome, 'unfinished');
  assert.equal(report.models[0].http[0].status, 429);
  assert.equal(report.checkpoints[0].rows, 20);
  assert.doesNotMatch(JSON.stringify(report), /secret|private request body|unrelated/);
});

test('preserves legacy completed stages and does not imply an unfinished stage succeeded', () => {
  const report = summarizeObservations([
    row(2000, 'query stage completed', { stage: 'old', startedAt: 1000, endedAt: 2000, durationMs: 1000, outcome: 'failed' }),
    row(2500, 'query stage started', { stage: 'pending', spanId: 'z', startedAt: 2500 }),
    row(3000, 'report observation', { event: 'checkpoint', phase: 'collecting' }),
  ]);
  assert.equal(report.stages[0].outcome, 'failed');
  assert.equal(report.stages[1].outcome, 'unfinished');
  assert.equal(report.stages[1].durationMs, 500);
  assert.equal(report.stageUnionMs, 1500);
});
