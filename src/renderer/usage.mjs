const format = new Intl.NumberFormat('vi-VN');
const dateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' });
const timeFormat = new Intl.DateTimeFormat('vi-VN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const labels = { antigravity: 'Antigravity', codex: 'Codex', '5h': '5 giờ', weekly: 'Hàng tuần', unknown: 'Khung chưa rõ' };
const PALETTE = ['#60a5fa', '#f59e0b', '#34d399', '#a78bfa', '#f472b6', '#22d3ee', '#fb7185'];
const SVG_NS = 'http://www.w3.org/2000/svg';
const sum = (rows, key) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);

function compact(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2).replace(/\.00$/, '') + 'M';
  if (n >= 10_000) return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return format.format(Math.round(n));
}

function usd(amount) {
  if (!Number.isFinite(amount)) return '—';
  return amount < 0.01 && amount > 0 ? '$' + amount.toFixed(4) : '$' + amount.toFixed(2);
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function renderSparkline(container, values) {
  if (!container) return;
  container.replaceChildren();
  const pts = values.length > 1 ? values : [0, ...(values.length ? values : [0])];
  const max = Math.max(...pts, 1);
  const w = 160, h = 28, pad = 2;
  const coords = pts.map((v, i) => {
    const x = (i / (pts.length - 1)) * w;
    const y = h - pad - ((v / max) * (h - pad * 2));
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none' });
  const area = svgEl('polygon', {
    points: `0,${h} ${coords.join(' ')} ${w},${h}`,
    fill: 'currentColor',
    'fill-opacity': '0.14'
  });
  const line = svgEl('polyline', {
    points: coords.join(' '),
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.6',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round'
  });
  svg.append(area, line);
  container.append(svg);
}

function renderDonut(container, slices, centerText) {
  if (!container) return;
  container.replaceChildren();
  const size = 120, r = 44, cx = 60, cy = 60, circ = 2 * Math.PI * r;
  const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}` });
  const total = slices.reduce((acc, s) => acc + s.value, 0);
  if (total <= 0) {
    svg.append(svgEl('circle', { cx, cy, r, fill: 'none', stroke: 'var(--border)', 'stroke-width': '12' }));
  } else {
    let offset = 0;
    for (const slice of slices) {
      if (slice.value <= 0) continue;
      const len = (slice.value / total) * circ;
      svg.append(svgEl('circle', {
        cx, cy, r,
        fill: 'none',
        stroke: slice.color,
        'stroke-width': '12',
        'stroke-dasharray': `${len.toFixed(2)} ${(circ - len).toFixed(2)}`,
        'stroke-dashoffset': (-offset).toFixed(2),
        transform: `rotate(-90 ${cx} ${cy})`
      }));
      offset += len;
    }
  }
  const label = document.createElement('span');
  label.className = 'usage-donut-center';
  label.textContent = centerText;
  container.append(svg, label);
}

export function usagePanel(root, api) {
  const get = selector => root.querySelector(selector);
  const control = get('#telemetry-enabled');
  const range = get('#usage-range');
  const model = get('#usage-model');
  const refresh = get('#usage-refresh');
  const quota = get('#usage-quota');
  const results = get('#usage-results');
  const summary = get('#usage-summary');
  const status = get('#usage-status');
  const heatmapEl = get('#usage-heatmap');
  const heatmapGroup = get('#heatmap-metric');
  const legendEl = get('#usage-legend');
  const eventsBody = get('#usage-events-body');
  const eventSearch = get('#usage-event-search');
  const eventStatus = get('#usage-event-status');

  let version = 0, enabled = false, models = [], daily = [], events = [], heatmapMetric = 'tokens';

  function renderQuota(snapshot) {
    quota.replaceChildren();
    for (const source of snapshot?.sources || []) {
      for (const group of source.groups) {
        for (const bucket of group.buckets) {
          const row = document.createElement('li');
          const key = document.createElement('span');
          const value = document.createElement('strong');
          key.textContent = labels[source.source] + ' · ' + group.name + ' · ' + (labels[bucket.window] || bucket.window);
          const reset = bucket.resetAt ? ' · Reset ' + dateFormat.format(bucket.resetAt) : '';
          const detail = document.createElement('small');
          detail.textContent = 'Cập nhật ' + dateFormat.format(source.observedAt) + reset;
          value.textContent = bucket.remainingPercent + '%' + (bucket.stale ? ' · cũ' : '');
          row.append(key, value, detail);
          quota.append(row);
        }
      }
    }
    if (!quota.childElementCount) {
      const empty = document.createElement('li');
      empty.textContent = 'Chưa có bản chụp quota.';
      quota.append(empty);
    }
  }

  const cacheHit = input => input.inputTokens ? format.format(Math.round(input.cacheReadTokens / input.inputTokens * 1000) / 10) + '%' : '—';

  function renderHeatmap() {
    if (!heatmapEl) return;
    heatmapEl.replaceChildren();
    const map = new Map(daily.map(d => [d.date, d[heatmapMetric] || 0]));
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const totalDays = 53 * 7;
    const start = new Date(today.getTime() - (totalDays - 1) * 86_400_000);
    const values = [];
    for (let i = 0; i < totalDays; i++) {
      const d = new Date(start.getTime() + i * 86_400_000);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      values.push({ key, val: map.get(key) || 0 });
    }
    const max = Math.max(...values.map(v => v.val), 0);
    for (const item of values) {
      const cell = document.createElement('span');
      cell.className = 'heat-cell';
      const level = !max || item.val <= 0 ? 0 : Math.min(4, Math.ceil((item.val / max) * 4));
      cell.dataset.level = String(level);
      const formatted = heatmapMetric === 'costUsd' ? usd(item.val) : compact(item.val);
      cell.title = `${item.key}: ${formatted}`;
      heatmapEl.append(cell);
    }
  }

  function renderEvents() {
    if (!eventsBody) return;
    const q = (eventSearch?.value || '').trim().toLowerCase();
    const st = eventStatus?.value || 'all';
    const selectedModel = model.value;
    const filtered = events.filter(ev => {
      if (selectedModel && ev.model !== selectedModel) return false;
      if (st === 'anomaly' && !ev.cacheAnomaly) return false;
      if (st === 'error' && !ev.errors) return false;
      if (q && !ev.model.toLowerCase().includes(q) && !ev.conversationId.toLowerCase().includes(q)) return false;
      return true;
    }).slice(0, 60);

    eventsBody.replaceChildren();
    if (!filtered.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'usage-empty-cell';
      td.textContent = 'Không có sự kiện phù hợp.';
      tr.append(td);
      eventsBody.append(tr);
      return;
    }
    for (const ev of filtered) {
      const tr = document.createElement('tr');
      if (ev.cacheAnomaly) tr.className = 'is-anomaly';
      else if (ev.errors) tr.className = 'is-error';

      const timeTd = document.createElement('td');
      timeTd.textContent = timeFormat.format(ev.timestamp);

      const modelTd = document.createElement('th');
      modelTd.scope = 'row';
      modelTd.textContent = ev.model;

      const speedTd = document.createElement('td');
      const speedParts = [];
      if (ev.tokensPerSec) speedParts.push(`${ev.tokensPerSec} tok/s`);
      if (ev.ttftMs) speedParts.push(`${(ev.ttftMs / 1000).toFixed(1)}s`);
      speedTd.textContent = speedParts.join(' · ') || (ev.errors ? 'Lỗi' : '—');

      const inTd = document.createElement('td');
      inTd.textContent = compact(ev.inputTokens);

      const cacheTd = document.createElement('td');
      cacheTd.textContent = `${ev.cacheHitRate}%`;
      if (ev.cacheAnomaly) {
        const tag = document.createElement('span');
        tag.className = 'anomaly-tag';
        tag.textContent = 'Rớt cache';
        cacheTd.append(' ', tag);
      }

      const outTd = document.createElement('td');
      outTd.textContent = compact(ev.outputTokens);

      const costTd = document.createElement('td');
      costTd.textContent = usd(ev.costUsd);

      tr.append(timeTd, modelTd, speedTd, inTd, cacheTd, outTd, costTd);
      eventsBody.append(tr);
    }
  }

  function renderUsage() {
    const rows = model.value ? models.filter(row => row.name === model.value) : models;
    const reqCount = sum(rows, 'requests');
    const errCount = sum(rows, 'errors');
    const inputTokens = sum(rows, 'inputTokens');
    const outputTokens = sum(rows, 'outputTokens');
    const cacheReadTokens = sum(rows, 'cacheReadTokens');
    const totalCost = sum(rows, 'costUsd');

    get('#usage-requests').textContent = rows.length ? format.format(reqCount) : '—';
    const successEl = get('#usage-success');
    if (successEl) successEl.textContent = `${format.format(Math.max(0, reqCount - errCount))} thành công`;
    get('#usage-errors').textContent = rows.length ? format.format(errCount) : '—';

    const tokensEl = get('#usage-tokens');
    if (tokensEl) tokensEl.textContent = rows.length ? compact(inputTokens + outputTokens) : '—';
    get('#usage-input').textContent = rows.length ? compact(inputTokens) : '—';
    get('#usage-output').textContent = rows.length ? compact(outputTokens) : '—';
    get('#usage-cache').textContent = cacheHit({ inputTokens, cacheReadTokens });

    const costEl = get('#usage-cost');
    const costAvgEl = get('#usage-cost-avg');
    if (costEl) costEl.textContent = rows.length ? usd(totalCost) : '—';
    if (costAvgEl) costAvgEl.textContent = reqCount ? `Trung bình ${usd(totalCost / reqCount)} / lượt` : 'Trung bình — / lượt';

    renderSparkline(get('#spark-requests'), daily.map(d => d.requests));
    renderSparkline(get('#spark-tokens'), daily.map(d => d.tokens));
    renderSparkline(get('#spark-cost'), daily.map(d => d.costUsd));
    renderHeatmap();

    const slices = rows.map((row, idx) => ({
      name: row.name,
      color: PALETTE[idx % PALETTE.length],
      tokens: (row.inputTokens || 0) + (row.outputTokens || 0),
      cost: row.costUsd || 0
    }));
    renderDonut(get('#donut-tokens'), slices.map(s => ({ color: s.color, value: s.tokens })), compact(inputTokens + outputTokens));
    renderDonut(get('#donut-cost'), slices.map(s => ({ color: s.color, value: s.cost })), usd(totalCost));

    if (legendEl) {
      legendEl.replaceChildren();
      for (const s of slices) {
        const li = document.createElement('li');
        const dot = document.createElement('span');
        dot.className = 'legend-dot';
        dot.style.background = s.color;
        const name = document.createElement('span');
        name.className = 'legend-name';
        name.textContent = s.name;
        const val = document.createElement('span');
        val.className = 'legend-val';
        val.textContent = `${compact(s.tokens)} · ${usd(s.cost)}`;
        li.append(dot, name, val);
        legendEl.append(li);
      }
    }

    results.replaceChildren();
    for (const row of rows) {
      const tr = document.createElement('tr');
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = row.name;
      tr.append(name);
      const cells = [
        format.format(row.requests),
        compact((row.inputTokens || 0) + (row.outputTokens || 0)),
        cacheHit(row),
        usd(row.costUsd || 0),
        row.avgTokensPerSec ? `${row.avgTokensPerSec}` : '—',
        row.peakTokensPerSec ? `${row.peakTokensPerSec}` : '—',
        format.format(row.errors)
      ];
      for (const value of cells) {
        const td = document.createElement('td');
        td.textContent = value;
        tr.append(td);
      }
      results.append(tr);
    }
    summary.hidden = !rows.length;
    renderEvents();
  }

  function replaceModels(next) {
    const selected = model.value;
    models = next;
    model.replaceChildren(new Option('Tất cả model', ''));
    for (const row of models) model.add(new Option(row.name, row.name));
    if (models.some(row => row.name === selected)) model.value = selected;
    renderUsage();
  }

  function reset() {
    version++;
    daily = [];
    events = [];
    replaceModels([]);
    quota.replaceChildren();
    refresh.disabled = !enabled;
    status.textContent = '';
  }

  async function load(force = false) {
    if (!enabled || root.hidden || document.hidden || root.closest('[hidden]')) return;
    const call = ++version;
    status.textContent = 'Đang đọc dữ liệu cục bộ…';
    refresh.disabled = true;
    const [a, b] = await Promise.allSettled([
      Promise.resolve().then(() => api.getQuota(force)),
      Promise.resolve().then(() => api.usage(range.value))
    ]);
    if (call !== version) return;
    refresh.disabled = false;
    renderQuota(a.status === 'fulfilled' ? a.value : null);
    const usage = b.status === 'fulfilled' ? b.value : null;
    daily = usage?.daily || [];
    events = usage?.events || [];
    replaceModels(usage?.modelDetails?.length ? usage.modelDetails : (usage?.models || []));
    if (!usage || usage.state === 'unavailable') status.textContent = 'Chưa đọc được telemetry của Antigravity App trên máy này.';
    else if (usage.state === 'partial') status.textContent = 'Một phần dữ liệu chưa đọc được. Số liệu dưới đây chỉ gồm các phiên đã đọc.';
    else status.textContent = models.length ? '' : 'Chưa có lượt sử dụng trong khoảng thời gian này.';
  }

  model.addEventListener('change', renderUsage);
  range.addEventListener('change', () => void load());
  refresh.addEventListener('click', () => void load(true));
  heatmapGroup?.addEventListener('click', event => {
    const btn = event.target.closest('button[data-metric]');
    if (!btn) return;
    heatmapMetric = btn.dataset.metric;
    for (const b of heatmapGroup.querySelectorAll('button')) b.classList.toggle('active', b === btn);
    renderHeatmap();
  });
  eventSearch?.addEventListener('input', renderEvents);
  eventStatus?.addEventListener('change', renderEvents);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && enabled && !models.length && !refresh.disabled) void load(); });
  return {
    load,
    reset,
    enable(value) {
      if (enabled !== value) reset();
      enabled = value;
      control.checked = value;
      get('#usage-data').hidden = !value;
      refresh.disabled = !value;
    }
  };
}
