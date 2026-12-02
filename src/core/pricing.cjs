'use strict';

// Standard API reference prices (USD per 1M tokens).
const MODEL_RATES = [
  { model: 'gemini-4-carbon', input: 4, cache: 0.2, output: 20 },
  { model: 'gemini-4-argon', input: 4, cache: 0.2, output: 20 },
  { model: 'gemini-4-neon', input: 3, cache: 0.15, output: 15 },
  { model: 'gemini-4-hydrogen', input: 1.5, cache: 0.075, output: 7.5 },
  { model: 'gemini-3-1-pro', input: 2, cache: 0.2, output: 12 },
  { model: 'gemini-3-8-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3-7-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3-6-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3-5-flash', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'claude-opus-5-5', input: 4, cache: 0.2, output: 20 },
  { model: 'claude-sonnet-5-5', input: 2, cache: 0.1, output: 10 },
  { model: 'claude-opus-4-6', input: 5, cache: 0.5, output: 25 },
  { model: 'claude-sonnet-4-6', input: 3, cache: 0.3, output: 15 },
  { model: 'gpt-oss-120b', input: 0.15, cache: 0.04, output: 0.6 }
];

function modelKey(label) {
  const raw = String(label || '').trim();
  if (/orchestrator/i.test(raw)) {
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/i);
    if (claude) return `claude-${claude[1].toLowerCase()}-${claude[2]}-${claude[3]}`;
    if (/hydrogen/i.test(raw)) return 'gemini-4-hydrogen';
    if (/neon/i.test(raw)) return 'gemini-4-neon';
    if (/argon/i.test(raw)) return 'gemini-4-argon';
    return 'gemini-4-carbon';
  }
  return raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2')
    .replace(/(gemini-\d+)\.(\d+)/, '$1-$2');
}

function findRate(label) {
  const key = modelKey(label);
  if (!key) return null;
  let best = MODEL_RATES.find(r => r.model === key) || null;
  if (!best) {
    for (const r of MODEL_RATES) {
      if (key.startsWith(`${r.model}-`) && (!best || r.model.length > best.model.length)) {
        best = r;
      }
    }
  }
  return best;
}

function estimateRequestCost(request) {
  const rate = findRate(request?.model);
  if (!rate) return 0;
  const totalIn = Math.max(0, Number(request?.inputTokens) || 0);
  const cacheRead = Math.min(totalIn, Math.max(0, Number(request?.cacheReadTokens) || 0));
  const uncachedIn = Math.max(0, totalIn - cacheRead);
  const out = Math.max(0, Number(request?.outputTokens) || 0);
  return (uncachedIn * rate.input + cacheRead * rate.cache + out * rate.output) / 1_000_000;
}

module.exports = {
  MODEL_RATES,
  modelKey,
  findRate,
  estimateRequestCost
};
