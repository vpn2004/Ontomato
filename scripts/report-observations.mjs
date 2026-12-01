import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Only structural fields leave the private source logs. No model text or tool payloads.
function pick(value, names) {
  return Object.fromEntries(names.filter(name => value[name] !== undefined && ['string', 'number', 'boolean'].includes(typeof value[name])).map(name => [name, value[name]]));
}
function union(intervals) {
  let end = -Infinity, total = 0;
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
}
export function summarizeObservations(input, turnKey) {
  const rows = input.filter(r => (!turnKey || r.turnKey === turnKey || r.turnKey?.startsWith(`${turnKey}.`)) &&
    ['query stage started', 'query stage completed', 'report observation'].includes(r.message));
  const times = rows.map(r => Date.parse(r.time)).filter(Number.isFinite);
  const snapshotAt = times.reduce((n, time) => Math.max(n, time), 0);
  const origin = times.length ? times.reduce((n, time) => Math.min(n, time), Infinity) : 0;
  const spans = new Map(), models = new Map(), tools = new Map(), checkpoints = [];
  let legacy = 0;
  for (const row of rows) {
    const d = row.data ?? {}, at = Date.parse(row.time);
    if (!Number.isFinite(at)) continue;
    if (row.message.startsWith('query stage ')) {
      const id = d.spanId ?? `legacy-${legacy++}`;
      const prior = spans.get(id) ?? {};
      spans.set(id, { ...prior, ...pick(row, ['turnKey']), ...pick(d, ['stage', 'spanId', 'parentSpanId', 'startedAt', 'endedAt', 'durationMs', 'outcome']),
        startedAt: d.startedAt ?? prior.startedAt ?? at });
    } else if (d.event === 'model.start' || d.event === 'model.end' || d.event === 'http.end') {
      if (typeof d.callId !== 'string') continue;
      const model = models.get(d.callId) ?? { callId: d.callId, ...pick(row, ['turnKey']), http: [] };
      Object.assign(model, pick(d, ['agentName', 'agentRunId']));
      if (d.event === 'model.start') Object.assign(model, { startedAt: at }, pick(d, ['timeoutMs', 'messages']));
      if (d.event === 'model.end') Object.assign(model, { endedAt: at }, pick(d, ['outcome', 'durationMs', 'attempts', 'firstOutputMs', 'firstOutputKind', 'inputTokens', 'outputTokens']));
      if (d.event === 'http.end') model.http.push({ at, ...pick(d, ['attempt', 'status', 'elapsedToHeadersOrErrorMs', 'requestBytes']) });
      models.set(d.callId, model);
    } else if (d.event === 'tool_execution_start' || d.event === 'tool_execution_end') {
      const id = `${d.agentRunId}:${d.toolCallId}`;
      const tool = tools.get(id) ?? {};
      Object.assign(tool, pick(d, ['agentName', 'agentRunId', 'tool', 'toolCallId', 'durationMs', 'isError', 'outputBytes']));
      tool[d.event === 'tool_execution_start' ? 'startedAt' : 'endedAt'] = at;
      tools.set(id, tool);
    } else if (['checkpoint', 'scope.check', 'report.check', 'collection'].includes(d.event)) {
      checkpoints.push({ at, ...pick(d, ['event', 'agentRunId', 'evidenceVersion', 'phase', 'stopCause', 'datasets', 'rows', 'statistics', 'sourceComplete', 'cacheHit', 'issueCount', 'passed', 'repeated', 'reportChars', 'elapsedMs', 'collectionMs', 'reasoningMs', 'remainingReasoningMs', 'remainingTotalMs']) });
    }
  }
  const stages = [...spans.values()].map(s => ({ ...s, outcome: s.outcome ?? 'unfinished',
    endedAt: s.endedAt ?? snapshotAt, durationMs: s.durationMs ?? Math.max(0, snapshotAt - s.startedAt) }));
  const calls = [...models.values()].map(m => ({ ...m, outcome: m.outcome ?? 'unfinished' }));
  return { schemaVersion: 1, turnKey, origin, snapshotAt,
    notes: ['Stage durations are inclusive and must not be summed. stageUnionMs merges overlapping intervals.',
      'Unfinished intervals end at the last observed timestamp, not a completion.',
      'HTTP time ends at response headers or error; provider queue and prefill are not separately observable.',
      'Model firstOutputMs includes reasoning or tool output; it is not the first visible page answer.',
      'A selected turn includes descendant supplemental-query turns.'],
    stageUnionMs: union(stages.map(s => [s.startedAt, s.endedAt])), stages, models: calls,
    tools: [...tools.values()], checkpoints };
}

function html(report) {
  const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  const width = Math.max(1, report.snapshotAt - report.origin);
  const rows = [...report.stages.map(s => ({ ...s, label: s.stage })), ...report.models.map(m => ({ ...m, label: m.agentName ?? 'model' }))];
  return `<!doctype html><meta charset="utf-8"><title>Report observations</title><style>body{font:14px system-ui;margin:24px;color:#24313e}table{width:100%;border-collapse:collapse}td{padding:6px;border-bottom:1px solid #eee}td:first-child{width:260px}.track{height:16px;position:relative;background:#f1f4f7}.bar{position:absolute;height:100%;background:#4782ae}.unfinished{background:#b88b37}pre{white-space:pre-wrap}</style><h1>Report observations</h1><p>${escape(report.turnKey ?? 'all turns')} · merged stage coverage ${(report.stageUnionMs / 1000).toFixed(1)} s</p><table>${rows.map(s => {
    const start = s.startedAt ?? report.origin, end = s.endedAt ?? report.snapshotAt;
    return `<tr><td>${escape(s.label)}</td><td>${escape(s.outcome)} · ${((s.durationMs ?? end - start) / 1000).toFixed(1)} s</td><td><div class="track"><div class="bar ${s.outcome === 'unfinished' ? 'unfinished' : ''}" style="left:${100 * (start - report.origin) / width}%;width:${100 * Math.max(0, end - start) / width}%"></div></div></td></tr>`;
  }).join('')}</table><pre>${escape(report.notes.join('\n'))}</pre>`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, output, turnKey] = process.argv.slice(2);
  if (!input || !output) throw new Error('Usage: node scripts/report-observations.mjs input.jsonl output-prefix [turnKey]');
  let invalidLines = 0;
  const rows = readFileSync(input, 'utf8').split('\n').flatMap(line => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line)]; } catch { invalidLines++; return []; }
  });
  const report = { ...summarizeObservations(rows, turnKey), invalidLines };
  writeFileSync(`${output}.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
  writeFileSync(`${output}.html`, html(report), { mode: 0o600 });
  console.log(JSON.stringify({ stages: report.stages.length, modelCalls: report.models.length, invalidLines }));
}
