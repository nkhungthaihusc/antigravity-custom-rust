const fs = require('node:fs');
const { join, basename } = require('node:path');
const { homedir } = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { estimateRequestCost } = require('./pricing.cjs');

const MAX_DATABASE_BYTES = 64 * 1024 * 1024;
const MAX_DATABASES = 96;
const MAX_ROWS = 12_000;
const DAY = 86_400_000;
const CONVERSATION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const defaultAppData = () => process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity');

const KNOWN_MODEL_ENUMS = new Map([
  [342, 'GPT-OSS 120B (Medium)'],
  [1016, 'Gemini 3.1 Pro (High)'],
  [1026, 'Claude Opus 4.6 (Thinking)'],
  [1035, 'Claude Sonnet 4.6 (Thinking)'],
  [1071, 'Gemini 3.6 Flash (High)'],
  [1132, 'Gemini 3.5 Flash (High)'],
  [1298, 'Gemini 3.7 Flash'],
  [1318, 'Gemini 3.8 Flash'],
  [1319, 'Gemini 3.8 Flash (Medium)'],
  [1320, 'Gemini 3.8 Flash'],
  [1401, 'Claude Opus 5.5 (Medium)'],
  [1402, 'Claude Opus 5.5 (High)'],
  [1417, 'Gemini 4 Argon (High)'],
  [1418, 'Gemini 4 Argon (Medium)'],
  [1419, 'Gemini 4 Argon (Low)'],
  [1427, 'Gemini 4 Carbon (High)'],
  [1437, 'Gemini 4 Carbon (Medium)'],
  [1525, 'Gemini 4 Hydrogen (High)'],
  [1526, 'Gemini 4 Hydrogen (Medium)'],
  [1528, 'Gemini 4 Hydrogen (XHigh)'],
  [1530, 'Gemini 4 Hydrogen (High)'],
  [1532, 'Gemini 4 Neon (High)'],
  [1533, 'Gemini 4 Neon (Medium)'],
  [1535, 'Gemini 4 Neon (XHigh)'],
  [1537, 'Orchestrator (Neon)'],
  [1668, 'Orchestrator (Argon)'],
  [1669, 'Gemini 4 Hydrogen (Orchestrator)']
]);

function varint(bytes, cursor) {
  let value = 0n;
  for (let shift = 0n; shift < 70n && cursor.offset < bytes.length; shift += 7n) {
    const part = bytes[cursor.offset++];
    value |= BigInt(part & 127) << shift;
    if (!(part & 128)) return Number(value);
  }
  throw new Error('Invalid varint');
}

// Interprets only the metadata fields used by the local dashboard.
function fields(bytes = Buffer.alloc(0)) {
  if (!(bytes instanceof Uint8Array)) throw new Error('Invalid message');
  const cursor = { offset: 0 };
  const values = new Map();
  while (cursor.offset < bytes.length) {
    const key = varint(bytes, cursor);
    const id = Math.floor(key / 8);
    const wire = key % 8;
    if (!id || id > 536_870_911) throw new Error('Invalid field');
    let value;
    if (wire === 0) value = varint(bytes, cursor);
    else {
      const length = wire === 2 ? varint(bytes, cursor) : wire === 1 ? 8 : wire === 5 ? 4 : -1;
      if (length < 0 || cursor.offset + length > bytes.length) throw new Error('Invalid message length');
      value = wire === 2 ? bytes.subarray(cursor.offset, cursor.offset + length) : null;
      cursor.offset += length;
    }
    if (!values.has(id)) values.set(id, []);
    values.get(id).push(value);
  }
  return values;
}

const first = (message, key) => message.get(key)?.[0] ?? undefined;
const nested = (message, key) => fields(first(message, key));
const number = (message, key) => {
  const value = first(message, key);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
};
const string = (message, key, limit = 100) => {
  const bytes = first(message, key);
  return bytes instanceof Uint8Array ? Buffer.from(bytes.subarray(0, limit * 4)).toString('utf8').slice(0, limit) : '';
};
const timestamp = (metadata, key) => {
  const value = nested(metadata, key);
  return number(value, 1) * 1000 + number(value, 2) / 1e6;
};

function decodeGeneration(bytes) {
  const generation = fields(bytes);
  const chat = nested(generation, 1);
  const usage = nested(chat, 4);
  const context = nested(nested(chat, 9), 10);
  const candidateName = string(chat, 21) || string(chat, 19);
  const modelEnum = number(chat, 3);
  const model = candidateName && /^[\p{L}\p{N} ._+():/-]+$/u.test(candidateName)
    ? candidateName
    : (KNOWN_MODEL_ENUMS.get(modelEnum) || (modelEnum ? 'Model #' + modelEnum : 'Chưa rõ model'));
  const stepIndices = (generation.get(2) || []).flatMap(item => {
    if (Number.isSafeInteger(item)) return [item];
    const indices = [];
    const cursor = { offset: 0 };
    while (cursor.offset < item.length && indices.length < 4096) indices.push(varint(item, cursor));
    return indices;
  });
  let requestId = '';
  for (const entry of chat.get(20) || []) {
    const metadata = fields(entry);
    if (string(metadata, 1) === 'request_id') { requestId = string(metadata, 2, 128); break; }
  }
  const cacheReadTokens = number(usage, 5);
  const usedTokens = number(context, 1);
  const maxTokens = number(context, 4);
  const errors = Boolean(string(generation, 5, 1));
  const reportedInput = first(context, 1);
  const hasContext = Number.isSafeInteger(reportedInput) && reportedInput >= 0;
  return {
    model, stepIndices, requestId, errors,
    recorded: usage.has(2) || usage.has(3) || usage.has(5) || errors,
    inputTokens: number(usage, 2) + cacheReadTokens,
    outputTokens: number(usage, 3),
    cacheReadTokens,
    ttftMs: timestamp(chat, 11) || null,
    streamingMs: timestamp(chat, 12) || null,
    context: hasContext ? { usedTokens, maxTokens: maxTokens >= usedTokens && maxTokens > 0 ? maxTokens : null } : null
  };
}

function signature(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('Non-regular SQLite file');
  return [stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}

function querySnapshot(file, directory, query) {
  const { DatabaseSync } = require('node:sqlite');
  const wal = file + '-wal';
  const original = [signature(file), signature(wal)];
  if (!original[0] || original.some(item => Number(item?.split(':')[0]) > MAX_DATABASE_BYTES)) return null;
  const work = join(directory, 'work');
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  const scratch = fs.mkdtempSync(join(work, 'telemetry-'));
  const snapshot = join(scratch, 'conversation.db');
  let database;
  try {
    fs.copyFileSync(file, snapshot);
    if (original[1]) fs.copyFileSync(wal, snapshot + '-wal');
    if (original[0] !== signature(file) || original[1] !== signature(wal)) return null;
    database = new DatabaseSync(snapshot, { readOnly: true });
    database.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    return query(database);
  } finally {
    try { database?.close(); } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  }
}

function readDatabase(database, sessionOnly) {
  const columns = new Set(database.prepare('PRAGMA table_info(steps)').all().map(column => column.name));
  const canCountCompactions = columns.has('step_type') && columns.has('step_payload');
  const checkpointFields = sessionOnly && canCountCompactions ? ', step_type, step_payload' + (columns.has('status') ? ', status' : '') : '';
  const steps = new Map();
  let compactions = 0, lastCompaction = -1, partial = false;
  for (const row of database.prepare('SELECT idx, metadata' + checkpointFields + ' FROM steps WHERE length(metadata) <= 524288 ORDER BY idx DESC LIMIT ?').iterate(MAX_ROWS + 1)) {
    if (steps.size >= MAX_ROWS) { partial = true; break; }
    try {
      const metadata = fields(row.metadata);
      steps.set(row.idx, timestamp(metadata, 1) || timestamp(metadata, 32));
      if (row.step_type === 23 && (row.status === 5 || ((row.status === undefined || row.status === 3) && row.step_payload?.length <= 524288 && nested(fields(row.step_payload), 30).has(5)))) {
        compactions++;
        lastCompaction = Math.max(lastCompaction, row.idx);
      }
    } catch { partial = true; }
  }
  const requests = [];
  let context = null, latestInputTokens = null, seen = 0;
  const totals = { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, ttftMs: null, tokensPerSec: null };
  const sessionRequests = new Set();
  for (const row of database.prepare('SELECT idx, data FROM gen_metadata WHERE length(data) <= 524288 ORDER BY idx DESC LIMIT ?').iterate(MAX_ROWS + 1)) {
    if (++seen > MAX_ROWS) { partial = true; break; }
    try {
      const generation = decodeGeneration(row.data);
      const times = generation.stepIndices.map(index => steps.get(index)).filter(time => time > 0);
      if (sessionOnly) {
        const afterCompaction = generation.stepIndices.some(index => index > lastCompaction);
        if (!context && generation.context && afterCompaction) {
          context = { model: generation.model, ...generation.context };
        }
        if (!generation.recorded || !times.length || (generation.requestId && sessionRequests.has(generation.requestId))) continue;
        if (generation.requestId) sessionRequests.add(generation.requestId);
        if (latestInputTokens === null && afterCompaction && generation.inputTokens > 0) latestInputTokens = generation.inputTokens;
        totals.requests++;
        totals.inputTokens += generation.inputTokens;
        totals.outputTokens += generation.outputTokens;
        totals.cacheReadTokens += generation.cacheReadTokens;
        if (totals.requests === 1) {
          totals.ttftMs = generation.ttftMs;
          if (generation.streamingMs >= 1000 && generation.outputTokens > 0) {
            totals.tokensPerSec = Math.round(generation.outputTokens * 10_000 / generation.streamingMs) / 10;
          }
        }
      } else if (generation.recorded && times.length) {
        requests.push({
          model: generation.model,
          requestId: generation.requestId,
          timestamp: Math.min(...times),
          errors: generation.errors,
          inputTokens: generation.inputTokens,
          outputTokens: generation.outputTokens,
          cacheReadTokens: generation.cacheReadTokens,
          ttftMs: generation.ttftMs,
          streamingMs: generation.streamingMs
        });
      }
    } catch { partial = true; }
  }
  return { requests, partial, context, latestInputTokens, totals: !partial && totals.requests ? totals : null, compactions: canCountCompactions && !partial ? compactions : null };
}

function readSessionMetrics({ appDataDir = defaultAppData(), directory, conversationId }) {
  if (!CONVERSATION_ID.test(conversationId)) return null;
  try {
    const found = querySnapshot(join(appDataDir, 'conversations', conversationId + '.db'), directory, db => readDatabase(db, true));
    return found ? { model: null, usedTokens: null, maxTokens: null, ...found.context, latestInputTokens: found.latestInputTokens, compactions: found.compactions, totals: found.totals } : null;
  } catch {
    return null;
  }
}

function formatDayKey(ms) {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function readUsage({ appDataDir = defaultAppData(), directory, range = 'today', now = Date.now() }) {
  const end = new Date(now);
  const cutoff = range === 'all'
    ? 0
    : range === '30d'
      ? now - 30 * DAY
      : range === '7d'
        ? now - 7 * DAY
        : new Date(end.getFullYear(), end.getMonth(), end.getDate()).getTime();
  const conversations = join(appDataDir, 'conversations');
  let files;
  try {
    files = fs.readdirSync(conversations, { withFileTypes: true }).flatMap(entry => {
      if (!entry.isFile() || !entry.name.endsWith('.db') || !CONVERSATION_ID.test(entry.name.slice(0, -3))) return [];
      const file = join(conversations, entry.name);
      return [{ file, modified: Math.max(fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0, fs.statSync(file + '-wal', { throwIfNoEntry: false })?.mtimeMs ?? 0) }];
    }).filter(entry => entry.modified >= cutoff).sort((a, b) => b.modified - a.modified);
  } catch {
    return { state: 'unavailable', models: [], modelDetails: [], daily: [], events: [], totalCostUsd: 0 };
  }
  const models = new Map();
  const modelDetails = new Map();
  const daily = new Map();
  const events = [];
  const seenRequests = new Set();
  let partial = files.length > MAX_DATABASES, inspected = 0, totalCostUsd = 0;
  const deadline = Date.now() + 8_000;
  for (const { file } of files.slice(0, MAX_DATABASES)) {
    if (Date.now() > deadline) { partial = true; break; }
    try {
      const data = querySnapshot(file, directory, db => readDatabase(db, false));
      if (!data) { partial = true; continue; }
      inspected++;
      partial ||= data.partial;
      const convId = basename(file, '.db').slice(0, 8);
      for (const request of data.requests) {
        if (request.timestamp < cutoff || request.timestamp > now + 60_000 || (request.requestId && seenRequests.has(request.requestId))) continue;
        if (request.requestId) seenRequests.add(request.requestId);
        const name = request.model;
        const costUsd = estimateRequestCost(request);
        totalCostUsd += costUsd;
        const tps = request.streamingMs >= 500 && request.outputTokens > 0
          ? Math.round((request.outputTokens * 10_000) / request.streamingMs) / 10
          : null;

        const model = models.get(name) || { name, requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
        model.requests++;
        model.errors += Number(request.errors);
        model.inputTokens += request.inputTokens;
        model.outputTokens += request.outputTokens;
        model.cacheReadTokens += request.cacheReadTokens;
        models.set(name, model);

        const detail = modelDetails.get(name) || {
          name, requests: 0, errors: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0,
          costUsd: 0, _tpsSum: 0, _tpsCount: 0, peakTokensPerSec: null
        };
        detail.requests++;
        detail.errors += Number(request.errors);
        detail.inputTokens += request.inputTokens;
        detail.outputTokens += request.outputTokens;
        detail.cacheReadTokens += request.cacheReadTokens;
        detail.costUsd += costUsd;
        if (tps !== null) {
          detail._tpsSum += tps;
          detail._tpsCount++;
          detail.peakTokensPerSec = detail.peakTokensPerSec === null ? tps : Math.max(detail.peakTokensPerSec, tps);
        }
        modelDetails.set(name, detail);

        const dayKey = formatDayKey(request.timestamp);
        const day = daily.get(dayKey) || { date: dayKey, requests: 0, errors: 0, tokens: 0, costUsd: 0 };
        day.requests++;
        day.errors += Number(request.errors);
        day.tokens += request.inputTokens + request.outputTokens;
        day.costUsd += costUsd;
        daily.set(dayKey, day);

        const cacheHitRate = request.inputTokens > 0
          ? Math.round((request.cacheReadTokens / request.inputTokens) * 1000) / 10
          : 0;
        events.push({
          timestamp: request.timestamp,
          model: name,
          conversationId: convId,
          errors: Boolean(request.errors),
          inputTokens: request.inputTokens,
          outputTokens: request.outputTokens,
          cacheReadTokens: request.cacheReadTokens,
          cacheHitRate,
          tokensPerSec: tps,
          ttftMs: request.ttftMs,
          costUsd,
          cacheAnomaly: false
        });
      }
    } catch { partial = true; }
  }

  events.sort((a, b) => a.timestamp - b.timestamp);
  const lastConvEvent = new Map();
  for (const ev of events) {
    const prev = lastConvEvent.get(ev.conversationId);
    if (prev && !ev.errors && !prev.errors && (ev.timestamp - prev.timestamp) <= 5 * 60_000
      && ev.inputTokens >= 10_000 && prev.cacheHitRate >= 50 && ev.cacheHitRate < 15) {
      ev.cacheAnomaly = true;
    }
    lastConvEvent.set(ev.conversationId, ev);
  }
  events.reverse();

  const sortedModels = [...models.values()].sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name));
  const sortedDetails = sortedModels.map(m => {
    const d = modelDetails.get(m.name);
    return {
      name: d.name,
      requests: d.requests,
      errors: d.errors,
      inputTokens: d.inputTokens,
      outputTokens: d.outputTokens,
      cacheReadTokens: d.cacheReadTokens,
      costUsd: Math.round(d.costUsd * 10000) / 10000,
      avgTokensPerSec: d._tpsCount ? Math.round((d._tpsSum / d._tpsCount) * 10) / 10 : null,
      peakTokensPerSec: d.peakTokensPerSec
    };
  });

  return {
    state: !inspected && files.length ? 'unavailable' : partial ? 'partial' : 'ready',
    models: sortedModels,
    modelDetails: sortedDetails,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    events: events.slice(0, 120),
    totalCostUsd: Math.round(totalCostUsd * 10000) / 10000
  };
}

function runUsageTask(action, options) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { agcUsage: true, action, options } });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(new Error('Không đọc được dữ liệu sử dụng.')); });
  });
}

if (!isMainThread && workerData?.agcUsage) {
  parentPort.postMessage(workerData.action === 'session' ? readSessionMetrics(workerData.options) : readUsage(workerData.options));
}

module.exports = { readUsage, readSessionMetrics, runUsageTask };
