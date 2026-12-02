const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { readUsage, readSessionMetrics, runUsageTask } = require('../src/core/usage.cjs');
const { estimateRequestCost } = require('../src/core/pricing.cjs');

const varint = number => {
  const bytes = [];
  let value = BigInt(number);
  while (value >= 128n) { bytes.push(Number(value & 127n) | 128); value >>= 7n; }
  return Buffer.from([...bytes, Number(value)]);
};
const numeric = (field, value) => Buffer.concat([varint(field * 8), varint(value)]);
const message = (field, ...parts) => {
  const bytes = Buffer.concat(parts.map(part => Buffer.from(part)));
  return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), bytes]);
};
const id = 'abcdef12-abcd-abcd-abcd-abcdef123456';

test('usage counts only scoped requests and reads context/compaction from a WAL snapshot', async () => {
  const root = fs.mkdtempSync(join(__dirname, '../work/usage-test-'));
  const conversations = join(root, 'antigravity', 'conversations');
  const work = join(root, 'custom');
  fs.mkdirSync(conversations, { recursive: true });
  const file = join(conversations, id + '.db');
  const db = new DatabaseSync(file);
  const now = Date.now();
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);');
    const addStep = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)');
    const addGeneration = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    for (const [index, at, model] of [[1, now - 1000, 'Gemini'], [2, now - 10 * 86_400_000, 'Old model'], [4, now - 500, 'Claude']]) {
      addStep.run(index, 1, 3, message(1, numeric(1, Math.floor(at / 1000))), null);
      addGeneration.run(index, Buffer.concat([
        message(1, message(21, model), message(4, numeric(2, 50), numeric(3, 25), numeric(5, 50)),
          message(9, message(10, numeric(1, 100), numeric(4, 200))), message(11, numeric(2, 250_000_000)), message(12, numeric(1, 2)),
          message(20, message(1, 'request_id'), message(2, 'request-' + index))),
        numeric(2, index), ...(index === 4 ? [message(5, 'private provider error')] : [])
      ]));
    }
    addStep.run(3, 23, 3, message(1, numeric(1, Math.floor(now / 1000))), message(30, message(5, 'private compaction summary')));
    addStep.run(5, 23, 3, message(1, numeric(1, Math.floor(now / 1000))), message(30, message(4, 'private title only')));
    const original = new Map(['', '-wal', '-shm'].map(suffix => [suffix, fs.readFileSync(file + suffix)]));
    const data = await runUsageTask('usage', { appDataDir: join(root, 'antigravity'), directory: work, range: '7d', now });
    assert.deepEqual(data.models.map(model => model.name), ['Claude', 'Gemini']);
    assert.deepEqual(data.models.find(model => model.name === 'Claude'), {
      name: 'Claude', requests: 1, errors: 1, inputTokens: 100, outputTokens: 25, cacheReadTokens: 50
    });
    assert.ok(!JSON.stringify(data).includes('private'));
    const context = readSessionMetrics({ appDataDir: join(root, 'antigravity'), directory: work, conversationId: id });
    assert.deepEqual(context, { model: 'Claude', usedTokens: 100, maxTokens: 200, latestInputTokens: 100, compactions: 1, totals: { requests: 3, inputTokens: 300, outputTokens: 75, cacheReadTokens: 150, ttftMs: 250, tokensPerSec: 12.5 } });
    for (const [suffix, bytes] of original) assert.deepEqual(fs.readFileSync(file + suffix), bytes);
    assert.deepEqual(fs.readdirSync(join(work, 'work')), []);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('unavailable telemetry and unsafe conversation identifiers fail closed', () => {
  const absent = join(__dirname, '../work/nonexistent-telemetry');
  assert.equal(readUsage({ appDataDir: absent, directory: absent }).state, 'unavailable');
  assert.equal(readSessionMetrics({ appDataDir: absent, directory: absent, conversationId: '../untrusted' }), null);
});

test('pricing estimates model cost and usage detects enum names and cache anomalies', () => {
  const cost = estimateRequestCost({ model: 'Gemini 4 Neon (High)', inputTokens: 1_000_000, cacheReadTokens: 800_000, outputTokens: 100_000 });
  assert.equal(Math.round(cost * 1000) / 1000, 2.22);

  const root = fs.mkdtempSync(join(__dirname, '../work/usage-anomaly-'));
  const conversations = join(root, 'antigravity', 'conversations');
  const work = join(root, 'custom');
  fs.mkdirSync(conversations, { recursive: true });
  const file = join(conversations, id + '.db');
  const db = new DatabaseSync(file);
  const now = Date.now();
  try {
    db.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB); CREATE TABLE steps (idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);');
    const addStep = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)');
    const addGen = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
    addStep.run(1, 1, 3, message(1, numeric(1, Math.floor((now - 60_000) / 1000))), null);
    addGen.run(1, Buffer.concat([
      message(1, numeric(3, 1526), message(4, numeric(2, 10_000), numeric(3, 500), numeric(5, 90_000)),
        message(20, message(1, 'request_id'), message(2, 'req-a'))),
      numeric(2, 1)
    ]));
    addStep.run(2, 1, 3, message(1, numeric(1, Math.floor((now - 10_000) / 1000))), null);
    addGen.run(2, Buffer.concat([
      message(1, numeric(3, 1526), message(4, numeric(2, 95_000), numeric(3, 500), numeric(5, 5_000)),
        message(20, message(1, 'request_id'), message(2, 'req-b'))),
      numeric(2, 2)
    ]));
    const data = readUsage({ appDataDir: join(root, 'antigravity'), directory: work, range: 'today', now });
    assert.equal(data.models[0].name, 'Gemini 4 Hydrogen (Medium)');
    assert.equal(data.events.length, 2);
    assert.equal(data.events[0].cacheAnomaly, true);
    assert.equal(data.events[1].cacheAnomaly, false);
    assert.ok(data.totalCostUsd > 0);
    assert.equal(data.daily.length, 1);
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
