const fs = require('node:fs/promises');
const { watch } = require('node:fs');
const { join, resolve, relative, isAbsolute, sep } = require('node:path');
const { homedir } = require('node:os');
const { atomicWrite } = require('./store.cjs');
const { withCredentialLock } = require('./credential-lock.cjs');

const SOURCES = ['antigravity', 'codex'];
const MAX_AGE_MS = 15 * 60_000;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_LOG_TAIL = 512 * 1024;

const safeLabel = value => typeof value === 'string' && /^[\p{L}\p{N} ._()\/+:-]{1,80}$/u.test(value.trim()) ? value.trim() : '';
const timestamp = value => {
  if (value && typeof value === 'object') value = Number(value.seconds) * 1000 + Number(value.nanos || 0) / 1e6;
  if (typeof value === 'string') value = Date.parse(value);
  return Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER ? Math.round(value) : null;
};
const windowId = (window, id) => {
  if (typeof window === 'string' && /^[a-z0-9][a-z0-9-]{0,23}$/.test(window)) return window;
  if (/weekly|7d/i.test(id)) return 'weekly';
  if (/5h|five.hour/i.test(id)) return '5h';
  return 'unknown';
};

function normalizeSource(sample) {
  if (!SOURCES.includes(sample?.source) || !Number.isSafeInteger(sample.observedAt) || sample.observedAt <= 0 || !Array.isArray(sample.groups)) return null;
  const groups = sample.groups.slice(0, 12).flatMap(group => {
    const name = safeLabel(group?.name);
    if (!name || !Array.isArray(group.buckets)) return [];
    const buckets = group.buckets.slice(0, 8).flatMap(bucket => {
      const id = safeLabel(bucket?.id);
      const percent = bucket?.remainingPercent;
      if (!id || !Number.isFinite(percent) || percent < 0 || percent > 100) return [];
      return [{ id, window: windowId(bucket.window, id), remainingPercent: Math.round(percent), resetAt: timestamp(bucket.resetAt) }];
    });
    return buckets.length ? [{ name, buckets }] : [];
  });
  return groups.length ? { source: sample.source, observedAt: sample.observedAt, groups } : null;
}

function normalizeAppQuota(groups, observedAt = Date.now()) {
  if (!Array.isArray(groups)) return null;
  return normalizeSource({ source: 'antigravity', observedAt, groups: groups.slice(0, 12).map(group => ({
    name: group?.displayName,
    buckets: Array.isArray(group?.buckets) ? group.buckets.slice(0, 8).filter(bucket => bucket && bucket.disabled !== true).map(bucket => {
      const fraction = bucket.remaining?.case === 'remainingFraction' ? bucket.remaining.value : bucket.remainingFraction;
      return {
        id: bucket.bucketId || bucket.window || 'unknown',
        window: bucket.window,
        remainingPercent: typeof fraction === 'number' ? fraction * 100 : null,
        resetAt: timestamp(bucket.resetTime) ?? timestamp(bucket.resetTimeMs)
      };
    }) : []
  })) });
}

function parseCodexQuota(text, fallbackAt) {
  let latest = null;
  for (const line of text.split('\n')) {
    if (!line.includes('"rate_limits"')) continue;
    try {
      const event = JSON.parse(line);
      const limits = event?.payload?.rate_limits ?? event?.rate_limits;
      if (!limits || (limits.limit_id && limits.limit_id !== 'codex')) continue;
      const observedAt = timestamp(event.timestamp) ?? fallbackAt;
      const buckets = ['primary', 'secondary'].map(id => {
        const bucket = limits[id];
        const minutes = bucket?.window_minutes;
        return {
          id,
          window: minutes === 300 ? '5h' : minutes === 10080 ? 'weekly' : Number.isSafeInteger(minutes) && minutes > 0 ? minutes + 'm' : 'unknown',
          remainingPercent: typeof bucket?.used_percent === 'number' ? 100 - bucket.used_percent : null,
          resetAt: timestamp(bucket?.resets_at * 1000)
        };
      });
      const sample = normalizeSource({ source: 'codex', observedAt, groups: [{ name: 'Codex', buckets }] });
      if (sample && (!latest || observedAt >= latest.observedAt)) latest = sample;
    } catch {}
  }
  return latest;
}

async function readSource(directory, source) {
  try {
    const handle = await fs.open(join(directory, 'quota-' + source + '.json'), 'r');
    try {
      const { size } = await handle.stat();
      if (size > MAX_JSON_BYTES) return null;
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await handle.read(buffer, 0, size, 0);
      const sample = normalizeSource(JSON.parse(buffer.toString('utf8', 0, bytesRead)));
      return sample?.source === source ? sample : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function readQuotaSnapshot(directory, now = Date.now()) {
  const sources = await Promise.all(SOURCES.map(source => readSource(directory, source)));
  return { schemaVersion: 1, sources: sources.filter(sample => sample && sample.observedAt <= now + 60_000).map(sample => ({
    ...sample,
    groups: sample.groups.map(group => ({
      ...group,
      buckets: group.buckets.map(bucket => ({
        ...bucket,
        stale: now - sample.observedAt >= MAX_AGE_MS || (bucket.resetAt !== null && now >= bucket.resetAt)
      }))
    }))
  })) };
}

function saveQuotaSource(directory, input, maySave = () => true) {
  const sample = normalizeSource(input);
  if (!sample || sample.observedAt > Date.now() + 60_000) return Promise.resolve(false);
  const file = join(directory, 'quota-' + sample.source + '.json');
  return withCredentialLock(file, async () => {
    const previous = await readSource(directory, sample.source);
    if (!maySave() || (previous && previous.observedAt >= sample.observedAt)) return false;
    await atomicWrite(file, sample);
    return true;
  });
}

const codexSessions = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');

async function readCodexQuotaFile(file) {
  try {
    const handle = await fs.open(file, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return null;
      const buffer = Buffer.alloc(Math.min(stat.size, MAX_LOG_TAIL));
      const start = stat.size - buffer.length;
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      const text = buffer.toString('utf8', 0, bytesRead);
      return parseCodexQuota(start ? text.slice(text.indexOf('\n') + 1) : text, Math.floor(stat.mtimeMs));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

function latestQuota(previous, sample) {
  return sample && (!previous || sample.observedAt > previous.observedAt) ? sample : previous;
}

async function readCodexQuota(sessions = codexSessions()) {
  const files = [];
  async function walk(directory, depth) {
    if (depth > 3) return;
    let entries;
    try { entries = await fs.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) await walk(file, depth + 1);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try { files.push({ file, mtime: (await fs.stat(file)).mtimeMs }); } catch {}
      }
    }
  }
  await walk(sessions, 0);
  let latest = null;
  for (const { file } of files.sort((a, b) => b.mtime - a.mtime).slice(0, 8)) {
    latest = latestQuota(latest, await readCodexQuotaFile(file));
  }
  return latest;
}

function createCodexQuotaMonitor(sessions = codexSessions()) {
  const directory = resolve(sessions);
  const changed = new Set();
  let watcher, current = null, pending, lastScan = 0, needsScan = true, closed = false;

  function startWatcher() {
    try {
      watcher = watch(directory, { recursive: true, persistent: false }, (event, name) => {
        if (!name || event === 'rename' || changed.size >= 64) needsScan = true;
        else if (name.endsWith('.jsonl')) changed.add(name);
      });
      watcher.on('error', () => {
        watcher?.close();
        watcher = null;
      });
    } catch {}
  }

  async function sample() {
    if (closed) return null;
    if (pending) return pending;
    const rescan = needsScan || (!watcher && Date.now() - lastScan >= 5000);
    if (!rescan && !changed.size) return current;
    const files = [...changed];
    changed.clear();
    needsScan = false;
    if (rescan) {
      lastScan = Date.now();
      if (!watcher) startWatcher();
    }
    pending = (async () => {
      if (rescan) current = latestQuota(current, await readCodexQuota(directory));
      else {
        const root = await fs.realpath(directory).catch(() => null);
        if (root) {
          for (const name of files) {
            const file = await fs.realpath(join(root, name)).catch(() => null);
            const rel = file && relative(root, file);
            if (rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) {
              current = latestQuota(current, await readCodexQuotaFile(file));
            }
          }
        }
      }
      return current;
    })().finally(() => { pending = null; });
    return pending;
  }

  return {
    sample,
    close() {
      closed = true;
      watcher?.close();
      watcher = null;
      changed.clear();
    }
  };
}

async function refreshCodexQuota(directory, maySave = () => true) {
  const sample = await readCodexQuota();
  if (maySave()) await saveQuotaSource(directory, sample, maySave);
  return readQuotaSnapshot(directory);
}

module.exports = { normalizeAppQuota, parseCodexQuota, readQuotaSnapshot, saveQuotaSource, refreshCodexQuota, createCodexQuotaMonitor };
