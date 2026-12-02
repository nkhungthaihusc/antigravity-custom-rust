const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, readFile, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { normalizeAppQuota, parseCodexQuota, readQuotaSnapshot, saveQuotaSource, createCodexQuotaMonitor } = require('../src/core/quota.cjs');

const at = Date.UTC(2026, 10, 28, 10);
const gemini = { displayName: 'Gemini', buckets: [
  { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0, resetTimeMs: at + 60_000 },
  { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.87, resetTimeMs: at + 600_000 }
] };

test('quota groups preserve zero, allow missing windows, and strip personal fields', () => {
  const source = normalizeAppQuota([gemini, { displayName: 'Claude', email: 'private@example.com', buckets: [
    { bucketId: 'claude-weekly', window: 'weekly', remainingFraction: NaN },
    { bucketId: 'disabled-5h', window: '5h', disabled: true, remainingFraction: 1 }
  ] }], at);
  assert.deepEqual(source.groups.map(group => group.buckets.map(bucket => bucket.remainingPercent)), [[0, 87]]);
  assert.equal(source.source, 'antigravity');
  assert.ok(!JSON.stringify(source).includes('private@example.com'));
});

test('Codex ignores bad lines and never guesses a missing or reset bucket', () => {
  const event = { timestamp: new Date(at).toISOString(), payload: { rate_limits: {
    primary: { window_minutes: 300, used_percent: 30, resets_at: at / 1000 + 30 },
    secondary: { window_minutes: 10080, used_percent: 5, resets_at: at / 1000 - 30 }
  } } };
  const sample = parseCodexQuota(JSON.stringify(event) + '\n{"rate_limits":', at);
  assert.deepEqual(sample.groups[0].buckets.map(bucket => [bucket.window, bucket.remainingPercent, bucket.resetAt]), [
    ['5h', 70, at + 30_000], ['weekly', 95, at - 30_000]
  ]);
  assert.equal(parseCodexQuota('{"type":"message"}', at), null);
});

test('quota snapshot is atomic, rejects old updates and marks expired windows stale', async () => {
  const directory = await mkdtemp(join(__dirname, '../work/quota-test-'));
  try {
    assert.deepEqual(await readQuotaSnapshot(directory, at), { schemaVersion: 1, sources: [] });
    await saveQuotaSource(directory, normalizeAppQuota([gemini], at));
    await saveQuotaSource(directory, normalizeAppQuota([gemini], at - 1));
    const snapshot = await readQuotaSnapshot(directory, at + 120_000);
    assert.equal(snapshot.sources[0].observedAt, at);
    assert.equal(snapshot.sources[0].groups[0].buckets[0].stale, true);
    assert.equal(snapshot.sources[0].groups[0].buckets[1].stale, false);
    assert.equal(JSON.parse(await readFile(join(directory, 'quota-antigravity.json'), 'utf8')).groups[0].buckets[0].remainingPercent, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('Codex monitor picks up a changed session log while polling', async () => {
  const directory = await mkdtemp(join(__dirname, '../work/quota-watch-'));
  const monitor = createCodexQuotaMonitor(directory);
  try {
    const file = join(directory, 'active.jsonl');
    const entry = (used_percent, time) => JSON.stringify({ timestamp: new Date(time).toISOString(),
      payload: { rate_limits: { primary: { window_minutes: 300, used_percent } } } }) + '\n';
    await writeFile(file, entry(10, at));
    assert.equal((await monitor.sample()).groups[0].buckets[0].remainingPercent, 90);
    await writeFile(file, entry(70, at + 1000));
    const deadline = Date.now() + 1500;
    let latest;
    do {
      await new Promise(resolve => setTimeout(resolve, 25));
      latest = await monitor.sample();
    } while (latest.groups[0].buckets[0].remainingPercent !== 30 && Date.now() < deadline);
    assert.equal(latest.groups[0].buckets[0].remainingPercent, 30);
  } finally {
    monitor.close();
    await rm(directory, { recursive: true, force: true });
  }
});
