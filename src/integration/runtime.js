function installAntigravityCustom(data) {
  if (location.origin !== data.origin) return { installed: false };
  if (window.__agcSettingsBridge) { window.__agcSettingsBridge.update(data); return { installed: true, version: 4 }; }
  // Remove legacy floating controls and previous elements when upgrading.
  window.__agcCleanup?.();
  document.querySelector('#antigravity-custom-companion')?.remove();
  document.querySelector('#agc-quota-hud')?.remove();
  document.querySelector('#agc-sidebar-quota-card')?.remove();
  document.querySelector('#agc-custom-theme-overrides')?.remove();

  let current = data, active = false, modal, pane, wrapper, tab, header, lastBounds = '', scheduled = false, destroyed = false;
  const originalChildren = new Map(), selectedButtons = new Map();
  const command = value => { if (typeof window.__agcCommand === 'function') window.__agcCommand(JSON.stringify(value)); };

  // 1. Wallpaper Layer (Supports ASCII Live, dynamic video wallpaper, and static image wallpaper)
  const wallpaper = document.createElement('div');
  wallpaper.id = 'antigravity-custom-wallpaper';
  wallpaper.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;mix-blend-mode:screen;transition:opacity 0.6s ease;overflow:hidden;';

  const wallpaperArt = document.createElement('div');
  wallpaperArt.id = 'antigravity-custom-wallpaper-art';
  wallpaperArt.style.cssText = 'height:100%;width:100%;background-size:cover;background-position:center;transition:filter 0.3s ease;';

  const wallpaperVideo = document.createElement('video');
  wallpaperVideo.id = 'antigravity-custom-wallpaper-video';
  wallpaperVideo.setAttribute('autoplay', '');
  wallpaperVideo.setAttribute('loop', '');
  wallpaperVideo.setAttribute('muted', '');
  wallpaperVideo.setAttribute('playsinline', '');
  wallpaperVideo.muted = true;
  wallpaperVideo.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;transition:filter 0.3s ease;pointer-events:none;';
  wallpaperVideo.hidden = true;

  const wallpaperAscii = document.createElement('canvas');
  wallpaperAscii.id = 'antigravity-custom-wallpaper-ascii';
  wallpaperAscii.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;transition:filter 0.3s ease;pointer-events:none;';
  wallpaperAscii.hidden = true;

  wallpaper.append(wallpaperArt, wallpaperVideo, wallpaperAscii);
  document.documentElement.append(wallpaper);

  let asciiRaf = 0, asciiStart = 0, asciiLastDraw = 0;
  function stopAsciiLoop() {
    if (asciiRaf) { cancelAnimationFrame(asciiRaf); asciiRaf = 0; }
  }
  function drawAsciiFrame(now) {
    const w = current.wallpaper || {};
    const engine = globalThis.__agcAsciiEngine;
    if (destroyed || !w.enabled || w.mode !== 'ascii' || !engine) { stopAsciiLoop(); return; }
    const reduced = !!(current.reducedMotion || matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (!reduced && now - asciiLastDraw < 33) {
      asciiRaf = requestAnimationFrame(drawAsciiFrame);
      return;
    }
    asciiLastDraw = now;
    const vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const pw = Math.max(1, Math.floor(vw * dpr)), ph = Math.max(1, Math.floor(vh * dpr));
    if (wallpaperAscii.width !== pw || wallpaperAscii.height !== ph) {
      wallpaperAscii.width = pw;
      wallpaperAscii.height = ph;
    }
    const ctx = wallpaperAscii.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const themeObj = engine.themes.find(t => t.id === (w.asciiTheme || 'aurora')) || engine.themes[0];
      if (!asciiStart) asciiStart = now;
      const sec = reduced ? 0 : (now - asciiStart) / 1000;
      engine.draw(ctx, vw, vh, themeObj, sec, 1, null, {
        glyphs: w.asciiGlyphs || 'ascii',
        scale: w.asciiScale || 'normal'
      });
    }
    if (!reduced && !document.hidden) {
      asciiRaf = requestAnimationFrame(drawAsciiFrame);
    } else {
      asciiRaf = 0;
    }
  }
  function startAsciiLoop() {
    stopAsciiLoop();
    if (!document.hidden) asciiRaf = requestAnimationFrame(drawAsciiFrame);
  }

  function updateWallpaper() {
    const w = current.wallpaper || {}, p = current.preset || {};
    wallpaper.hidden = !w.enabled;
    if (!w.enabled) {
      wallpaperVideo.pause();
      stopAsciiLoop();
      return;
    }
    const opacity = typeof w.opacity === 'number' ? w.opacity : 20;
    wallpaper.style.opacity = String(opacity / 100);
    const blurPx = `blur(${w.blur || 0}px)`;

    if (w.mode === 'ascii' && globalThis.__agcAsciiEngine) {
      wallpaperVideo.hidden = true;
      wallpaperVideo.pause();
      wallpaperArt.hidden = true;
      wallpaperAscii.hidden = false;
      wallpaperAscii.style.filter = blurPx;
      startAsciiLoop();
      return;
    }

    stopAsciiLoop();
    wallpaperAscii.hidden = true;

    // Always keep static poster ready underneath as fallback
    wallpaperArt.hidden = false;
    wallpaperArt.style.filter = blurPx;
    wallpaperArt.style.backgroundImage = `radial-gradient(ellipse at 70% 42%,${p.accent || '#5ddddd'}33,transparent 65%)`;
    if (/^data:image\/(png|jpeg|webp|gif);base64,/.test(current.wallpaperData || '')) {
      wallpaperArt.style.backgroundImage = `url("${current.wallpaperData}")`;
    }

    const isVideo = !!(current.wallpaperIsVideo || w.mode === 'video');
    if (isVideo && current.wallpaperVideoUrl) {
      wallpaperVideo.hidden = false;
      wallpaperVideo.style.filter = blurPx;
      wallpaperVideo.onplaying = () => { wallpaperArt.hidden = true; };
      wallpaperVideo.onerror = () => { wallpaperVideo.hidden = true; wallpaperArt.hidden = false; };
      if (wallpaperVideo.src !== current.wallpaperVideoUrl) {
        wallpaperVideo.src = current.wallpaperVideoUrl;
        wallpaperVideo.load();
      }
      wallpaperVideo.play().catch(() => {
        wallpaperVideo.hidden = true;
        wallpaperArt.hidden = false;
      });
    } else {
      wallpaperVideo.hidden = true;
      wallpaperVideo.pause();
    }
  }
  // 2. In-App Theme Styling Overrides
  const themeStyle = document.createElement('style');
  themeStyle.id = 'agc-custom-theme-overrides';
  document.head.append(themeStyle);

  function updateTheme() {
    const p = current.preset || {};
    card.dataset.tone = p.mode === 'light' ? 'light' : 'dark';
    const accent = p.accent || '#22d3ee';
    themeStyle.textContent = `
      :root {
        --agc-accent: ${accent};
        --agc-accent-glow: ${accent}40;
      }
      #agc-context-indicator {
        display: inline-flex;
        align-items: center;
        flex: 0 1 auto;
        flex-wrap: wrap;
        align-self: center;
        gap: 5px 6px;
        min-width: 0;
        margin-inline-start: 8px;
        color: var(--foreground, inherit);
        font-size: .88em;
        font-variant-numeric: tabular-nums;
        pointer-events: none;
      }
      .agc-composer-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-height: 24px;
        padding: 2px 8px;
        line-height: 1.25;
        border-radius: 8px;
        background: color-mix(in srgb, var(--foreground, currentColor) 8%, transparent);
        white-space: nowrap;
        pointer-events: auto;
      }
      .agc-composer-chip[data-kind="quota"],
      .agc-composer-chip[data-kind="speed"] {
        color: color-mix(in srgb, #15956d 46%, var(--foreground, currentColor));
      }
      .agc-composer-chip[data-empty],
      .agc-composer-chip[data-stale],
      .agc-composer-compactions {
        color: var(--muted-foreground, currentColor);
      }
      .agc-composer-compactions {
        font-size: .9em;
      }
      .agc-composer-dial {
        flex: none;
        position: relative;
        width: 12px;
        height: 12px;
        border: 1.5px solid currentColor;
        border-radius: 50%;
      }
      [data-kind="context"] .agc-composer-dial {
        border: 0;
        background: conic-gradient(currentColor var(--agc-context-fill, 0%), color-mix(in srgb, currentColor 24%, transparent) 0);
        mask: radial-gradient(transparent 48%, #000 53%);
      }
      :is([data-kind="quota"], [data-kind="speed"]) .agc-composer-dial::after {
        content: '';
        position: absolute;
      }
      [data-kind="quota"] .agc-composer-dial::after {
        inset: 1.5px;
        border: 1px solid currentColor;
        border-radius: 50%;
      }
      [data-kind="speed"] .agc-composer-dial::after {
        top: 2px;
        left: 4px;
        width: 1.5px;
        height: 4px;
        background: currentColor;
        transform: rotate(35deg);
        transform-origin: bottom;
      }
      @property --agc-beam-angle {
        syntax: '<angle>';
        inherits: false;
        initial-value: 0deg;
      }
      @keyframes agc-composer-orbit { to { --agc-beam-angle: 360deg; } }
      [data-agc-beam-position] { position: relative; }
      #agc-composer-beam {
        position: absolute;
        inset: 0;
        z-index: 1;
        border-radius: inherit;
        padding: 2px;
        pointer-events: none;
        background: conic-gradient(from var(--agc-beam-angle, 0deg),
          #4285f422, #4285f422 59%, #4285f4 68%, #34a853 78%, #fbbc04 86%, #ea4335 92%, #4285f422);
        mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
        mask-composite: exclude;
        animation: agc-composer-orbit 3.4s linear infinite;
      }
      #agc-composer-beam[data-still] { animation: none; }
      @media (prefers-reduced-motion: reduce) { #agc-composer-beam { animation: none; } }
      .agc-glow-accent {
        border-color: ${accent} !important;
        box-shadow: 0 0 12px ${accent}40 !important;
      }
    `;
  }

  const card = document.createElement('section');
  card.id = 'agc-sidebar-quota-card';
  card.setAttribute('aria-label', 'Quota và phiên Antigravity');
  const shadow = card.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host {
        --panel: #151c27;
        --tile: #1c2635;
        --stroke: #344155;
        --track: #364359;
        --text: #f4f7fc;
        --muted: #aebcd0;
        --agy: #91b9ff;
        --codex: #80dfc2;
        --low: #ffbf91;
        display: block;
        min-width: 0;
        margin: 8px;
        color: var(--text);
        font: 12px / 1.35 "Segoe UI", system-ui, sans-serif;
      }
      :host([data-tone="light"]) {
        --panel: #f9fbfd;
        --tile: #edf2f8;
        --stroke: #cbd5e1;
        --track: #c7d3e2;
        --text: #17243a;
        --muted: #4c5d76;
        --agy: #2459a8;
        --codex: #14745b;
        --low: #9c421c;
      }
      * { box-sizing: border-box; }
      .hud {
        padding: 11px;
        border: 1px solid var(--stroke);
        border-radius: 12px;
        background: var(--panel);
        box-shadow: 0 4px 14px rgb(0 0 0 / 14%);
      }
      header, .source-heading, .row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
      }
      h2, h3, p { margin: 0; }
      h2 { font-size: 14px; font-weight: 650; }
      h3 { font-size: 11px; font-weight: 650; }
      header button {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-height: 27px;
        padding: 3px 8px;
        border: 1px solid var(--stroke);
        border-radius: 7px;
        background: var(--tile);
        color: var(--text);
        font: inherit;
        font-size: 11px;
        cursor: pointer;
      }
      header button:hover:not(:disabled) {
        border-color: var(--agy);
      }
      header button:focus-visible { outline: 2px solid var(--agy); outline-offset: 2px; }
      header button:disabled { opacity: .62; cursor: wait; }
      .refresh-icon { color: var(--agy); font: 15px / 1 system-ui, sans-serif; }
      #quota-list { margin-top: 10px; }
      .source { --quota-color: var(--agy); }
      .source[data-provider="codex"] { --quota-color: var(--codex); }
      .source + .source { border-top: 1px solid var(--stroke); margin-top: 9px; padding-top: 9px; }
      .source-heading, .model-name { margin-bottom: 5px; }
      .source-heading h3 { display: flex; align-items: center; gap: 6px; }
      .source-heading h3::before {
        content: "";
        flex: 0 0 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--quota-color);
      }
      .source-heading time, .model-name, .reset, #status, small {
        color: var(--muted);
        font-size: 10px;
      }
      .source-heading time { text-align: right; }
      .model + .model { margin-top: 7px; }
      .model-name, .window-title, .row > span { overflow-wrap: anywhere; }
      .quota-buckets {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 88px), 1fr));
        gap: 6px;
      }
      .quota-bucket {
        display: grid;
        align-content: start;
        gap: 3px;
        min-width: 0;
        padding: 6px 7px;
        border: 1px solid var(--stroke);
        border-radius: 7px;
        background: var(--tile);
      }
      .window-title { color: var(--muted); font-size: 10px; }
      .percent {
        color: var(--quota-color);
        font-size: 18px;
        line-height: 1.05;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .quota-bucket[data-level="low"] { --quota-color: var(--low); }
      .quota-bucket[data-level="stale"] { --quota-color: var(--muted); }
      .meter { overflow: hidden; height: 3px; border-radius: 4px; background: var(--track); }
      .meter > span { display: block; height: 100%; border-radius: inherit; background: var(--quota-color); }
      .meta { display: grid; gap: 2px; line-height: 1.35; }
      .stale { color: var(--muted); font-size: 10px; font-weight: 600; }
      #status:not(:empty) { margin-top: 7px; }
      .empty { padding: 7px; border-radius: 7px; background: var(--tile); color: var(--muted); }
      #session-usage:not(:empty), #sessions:not(:empty) {
        margin-top: 9px;
        padding-top: 8px;
        border-top: 1px solid var(--stroke);
      }
      #session-usage small { display: block; margin-top: 3px; }
      .row { margin-top: 4px; font-size: 11px; }
      .row .value { color: var(--muted); text-align: right; }
    </style>
    <div class="hud">
      <header>
        <h2>Quota</h2>
        <button type="button" aria-label="Làm mới quota"><span class="refresh-icon" aria-hidden="true">↻</span>Làm mới</button>
      </header>
      <p id="status" role="status"></p>
      <div id="quota-list"></div>
      <div id="session-usage"></div>
      <div id="sessions"></div>
    </div>
  `;
  const quotaList = shadow.querySelector('#quota-list');
  const notice = shadow.querySelector('#status');
  const refreshButton = shadow.querySelector('button');
  const QUOTA_POLL_MS = 1000;
  let quota = current.quota, quotaTimer, sessionTimer, quotaRequest, retryQuotaAt = 0;
  let publishedGroups = '', publishedAt = 0, renderedQuota = '';
  const sessions = shadow.querySelector('#sessions');
  const sessionUsage = shadow.querySelector('#session-usage');
  const formatNumber = new Intl.NumberFormat('vi-VN');
  const contextChip = document.createElement('span');
  contextChip.id = 'agc-context-indicator';
  contextChip.setAttribute('role', 'group');
  contextChip.setAttribute('aria-label', 'Chỉ số phiên Antigravity');
  let composerMetricsKey = '';
  const metricNumber = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
  const composerBeam = document.createElement('div');
  composerBeam.id = 'agc-composer-beam';
  composerBeam.setAttribute('aria-hidden', 'true');
  let workingSession = '';
  const currentSessionId = () => location.pathname.match(/^\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:\/|$)/i)?.[1] || '';
  const statusNames = { running: 'Đang chạy', waiting: 'Chờ duyệt', stopping: 'Đang dừng', complete: 'Hoàn tất', ended: 'Đã kết thúc' };
  const lifecycle = new Map();
  let context = null, contextId = '', lastContextPoll = 0, lastSessionRender = '';

  const windowNames = { '5h': '5 giờ', weekly: 'Hàng tuần', unknown: 'Khung chưa rõ' };

  function addText(parent, tag, value, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    parent.append(node);
    return node;
  }

  const quotaTime = new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const quotaDate = new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit' });
  const windowOrder = { '5h': 0, weekly: 1 };

  function addQuotaTime(parent, timestamp, prefix, showDate = false) {
    const date = new Date(timestamp);
    if (!timestamp || !Number.isFinite(date.getTime())) return;
    const stamp = quotaTime.format(date) + (showDate ? ' ' + quotaDate.format(date) : '');
    const time = addText(parent, 'time', prefix + ' ' + stamp, 'reset');
    time.dateTime = date.toISOString();
    time.title = prefix + ' ' + date.toLocaleString('vi-VN');
  }

  function renderQuota() {
    const now = Date.now();
    const sources = quota?.sources || [];
    const signature = JSON.stringify([new Date(now).toDateString(), sources, sources.map(source => [
      now - source.observedAt >= 900_000,
      source.groups.flatMap(group => group.buckets.map(bucket => bucket.resetAt != null && bucket.resetAt <= now))
    ])]);
    if (signature === renderedQuota) return;
    renderedQuota = signature;
    quotaList.replaceChildren();
    if (!quota?.sources?.length) {
      addText(quotaList, 'p', 'Chưa có dữ liệu quota', 'empty');
      return;
    }
    for (const source of sources) {
      const label = source.source === 'codex' ? 'Codex' : 'Antigravity';
      const section = addText(quotaList, 'div', '', 'source');
      section.dataset.provider = source.source;
      const heading = addText(section, 'div', '', 'source-heading');
      addText(heading, 'h3', label);
      addQuotaTime(heading, source.observedAt, 'Cập nhật',
        new Date(source.observedAt).toDateString() !== new Date(now).toDateString());
      for (const group of source.groups) {
        const model = addText(section, 'div', '', 'model');
        if (group.name !== label) addText(model, 'p', group.name, 'model-name');
        const grid = addText(model, 'div', '', 'quota-buckets');
        const buckets = [...group.buckets].sort((a, b) => (windowOrder[a.window] ?? 2) - (windowOrder[b.window] ?? 2));
        for (const bucket of buckets) {
          const tile = addText(grid, 'div', '', 'quota-bucket');
          const expired = bucket.resetAt != null && bucket.resetAt <= now;
          const stale = bucket.stale || expired || now - source.observedAt >= 900_000;
          const percentage = bucket.remainingPercent;
          tile.dataset.level = stale ? 'stale' : percentage <= 20 ? 'low' : 'normal';
          addText(tile, 'span', windowNames[bucket.window] || bucket.window, 'window-title');
          addText(tile, 'strong', percentage + '%', 'percent');
          const meter = addText(tile, 'div', '', 'meter');
          meter.setAttribute('aria-hidden', 'true');
          addText(meter, 'span', '').style.width = percentage + '%';
          if (bucket.resetAt || stale) {
            const meta = addText(tile, 'div', '', 'meta');
            addQuotaTime(meta, bucket.resetAt, 'Reset', true);
            if (stale) addText(meta, 'span', 'Dữ liệu cũ', 'stale');
          }
        }
      }
    }
  }

  function appProviders() {
    const sources = [
      document.querySelector('[aria-label="Message input"],[data-testid="model-selector-trigger"]'),
      document.querySelector('a[href="/customizations"]'),
      document.querySelector('#root')?.firstElementChild
    ];
    const values = new Set();
    for (const source of sources.filter(Boolean)) {
      const key = Object.keys(source).find(name => name.startsWith('__reactFiber$'));
      let fiber = source[key];
      for (let depth = 0; fiber && depth < 200; depth++, fiber = fiber.return) {
        const value = fiber.memoizedProps?.value;
        if (value && typeof value === 'object') values.add(value);
      }
    }
    return [...values];
  }

  function removeComposerBeam() {
    composerBeam.parentElement?.removeAttribute('data-agc-beam-position');
    composerBeam.remove();
  }

  function renderComposerMetrics(modelLabel, id) {
    const sample = quota?.sources?.find(source => source.source === 'antigravity');
    const families = [/\b(?:claude|gpt|3p)\b/i, /\bargon\b/i, /\bgemini\b/i];
    const family = families.find(pattern => pattern.test(modelLabel));
    const group = family && sample?.groups.find(item => family.test([item.name, ...item.buckets.map(bucket => bucket.id)].join(' ')));
    const buckets = ['5h', 'weekly'].map(window => group?.buckets.find(bucket => bucket.window === window));
    const now = Date.now();
    const stale = buckets.some(bucket => bucket && (bucket.stale || (bucket.resetAt && bucket.resetAt <= now) || now - sample.observedAt >= 900_000));
    const usage = contextId === id ? context : null;
    const usedTokens = usage?.usedTokens ?? usage?.latestInputTokens;
    const maxTokens = usage?.maxTokens;
    const percent = maxTokens > 0 && Number.isFinite(usage?.usedTokens) ? usage.usedTokens * 100 / maxTokens : null;
    const speed = usage?.totals?.tokensPerSec;
    const key = JSON.stringify([group?.name, buckets, stale, usedTokens, maxTokens, percent, usage?.compactions, speed]);
    if (key === composerMetricsKey) return;
    composerMetricsKey = key;
    contextChip.replaceChildren();

    function metric(kind, text, label, empty) {
      const chip = addText(contextChip, 'span', '', 'agc-composer-chip');
      chip.dataset.kind = kind;
      chip.toggleAttribute('data-empty', empty);
      chip.title = label;
      const icon = addText(chip, 'span', '', 'agc-composer-dial');
      icon.setAttribute('aria-hidden', 'true');
      addText(chip, 'span', text);
      return chip;
    }

    const contextText = percent === null
      ? (Number.isFinite(usedTokens) ? metricNumber.format(usedTokens) + ' token' : 'Context —')
      : metricNumber.format(percent) + '%';
    const contextLabel = Number.isFinite(usedTokens)
      ? (maxTokens > 0 ? 'Context ' + formatNumber.format(usedTokens) + ' / ' + formatNumber.format(maxTokens) + ' token'
        : usage?.usedTokens == null ? 'Token đầu vào của lượt gần nhất' : 'Token context đã dùng')
      : 'Chưa có số liệu context';
    const contextMetric = metric('context', contextText, contextLabel, !Number.isFinite(usedTokens));
    if (percent !== null) contextMetric.style.setProperty('--agc-context-fill', Math.min(100, percent) + '%');
    if (usage?.compactions != null) addText(contextMetric, 'span', '· Nén ' + usage.compactions, 'agc-composer-compactions');
    const values = buckets.map(bucket => bucket ? bucket.remainingPercent + '%' : '—');
    const quotaMetric = metric('quota', values.join(' / '),
      (group ? group.name + ' · ' : 'Quota · ') + '5 giờ ' + values[0] + ' · Hàng tuần ' + values[1] + (stale ? ' · Dữ liệu cũ' : ''),
      !buckets.some(Boolean));
    quotaMetric.toggleAttribute('data-stale', stale);
    metric('speed', (Number.isFinite(speed) ? metricNumber.format(speed) : '—') + ' tok/s',
      Number.isFinite(speed) ? 'Tốc độ sinh token của lượt gần nhất' : 'Chưa có số liệu tốc độ', !Number.isFinite(speed));
  }

  function attachComposer() {
    const id = currentSessionId();
    const modelSelector = '[data-testid="model-selector-trigger"]';
    const selector = document.querySelector('.surface-composer-card ' + modelSelector) || document.querySelector(modelSelector);
    if (destroyed || !current.telemetryEnabled || document.hidden || !selector) {
      contextChip.remove();
      removeComposerBeam();
      return;
    }

    let frame = selector.closest('.surface-composer-card');
    if (!frame) {
      const input = document.querySelector('[aria-label="Message input"]');
      for (let node = selector.parentElement, depth = 0; input && node && node !== document.body && depth < 7; node = node.parentElement, depth++) {
        if (node.contains(input)) {
          frame = node;
          break;
        }
      }
    }
    renderComposerMetrics(selector.textContent, id);
    let anchor = selector;
    for (let parent = anchor.parentElement, depth = 0; parent && parent !== document.body && depth < 7; parent = anchor.parentElement, depth++) {
      const style = getComputedStyle(parent);
      if (['flex', 'inline-flex'].includes(style.display) && style.flexDirection.startsWith('row')) break;
      if (parent === frame) break;
      anchor = parent;
    }
    if (anchor === frame || !anchor.parentElement || anchor.parentElement === document.body) anchor = selector;
    if (contextChip.previousElementSibling !== anchor) anchor.after(contextChip);

    if (!frame || !id || workingSession !== id) {
      removeComposerBeam();
      return;
    }
    composerBeam.toggleAttribute('data-still', Boolean(current.reducedMotion));
    if (composerBeam.parentElement !== frame) {
      removeComposerBeam();
      if (getComputedStyle(frame).position === 'static') frame.setAttribute('data-agc-beam-position', '');
      frame.append(composerBeam);
    }
  }

  function renderContext() {
    sessionUsage.replaceChildren();
    if (context?.totals) {
      const { requests, inputTokens, outputTokens, cacheReadTokens, ttftMs, tokensPerSec } = context.totals;
      addText(sessionUsage, 'h3', 'Phiên hiện tại');
      addText(sessionUsage, 'small', formatNumber.format(requests) + ' lượt · ' + formatNumber.format(inputTokens) + ' vào · ' + formatNumber.format(outputTokens) + ' ra');
      if (inputTokens) addText(sessionUsage, 'small', 'Cache hit ' + Math.round(100 * cacheReadTokens / inputTokens) + '%');
      if (ttftMs != null || tokensPerSec != null) addText(sessionUsage, 'small', [ttftMs == null ? '' : 'TTFT ' + Math.round(ttftMs) + ' ms', tokensPerSec == null ? '' : tokensPerSec + ' tok/s'].filter(Boolean).join(' · '));
    }
    attachComposer();
  }

  function sampleSessions() {
    if (destroyed || !current.telemetryEnabled || document.hidden) return;
    const now = Date.now();
    const id = currentSessionId();
    if (id !== contextId) {
      contextId = id;
      context = null;
      renderContext();
      lastContextPoll = 0;
    }
    workingSession = '';
    const providers = appProviders();
    let summaries;
    for (const provider of providers) {
      try {
        summaries = provider.store?.getState?.()?.trajectorySummaries?.summaries;
        if (summaries) break;
      } catch {}
    }
    if (summaries && typeof summaries === 'object') {
      for (const [conversationId, summary] of Object.entries(summaries).slice(0, 500)) {
        if (!summary || summary.annotations?.archived || summary.trajectoryMetadata?.parentConversationId) continue;
        const previous = lifecycle.get(conversationId);
        const reason = Number(summary.latestExecutorTerminationReason ?? summary.terminationReason);
        const active = Number(summary.status);
        const terminal = [1, 2, 3, 6, 11].includes(reason);
        let status;
        if (Array.isArray(summary.waitingSteps) && summary.waitingSteps.length) status = 'waiting';
        else if (active === 3) status = 'stopping';
        else if ([2, 4].includes(active) || summary.hasRunningSubagents || (!terminal && summary.notFullyIdle)) status = 'running';
        else if (previous && previous.endedAt === null && (terminal || summary.killed)) status = reason === 1 && !summary.killed ? 'complete' : 'ended';
        if (conversationId === id && status === 'running') workingSession = id;
        if (status) {
          const title = typeof summary.annotations?.title === 'string' ? summary.annotations.title.trim().slice(0, 120) : '';
          lifecycle.set(conversationId, { status, title: title || 'Phiên Antigravity', endedAt: status === 'complete' || status === 'ended' ? now : null });
        }
      }
      for (const [conversationId, item] of lifecycle) {
        if ((item.endedAt !== null && now - item.endedAt > 5 * 60_000) || !Object.hasOwn(summaries, conversationId)) lifecycle.delete(conversationId);
      }
    } else {
      lifecycle.clear();
    }
    const order = ['waiting', 'running', 'stopping', 'complete', 'ended'];
    const rows = [...lifecycle.values()].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)).slice(0, 8);
    const next = JSON.stringify(rows);
    if (next !== lastSessionRender) {
      lastSessionRender = next;
      sessions.replaceChildren();
      if (rows.length) addText(sessions, 'h3', 'Phiên theo dõi');
      for (const row of rows) {
        const item = sessions.appendChild(document.createElement('div'));
        item.className = 'row';
        addText(item, 'span', row.title);
        addText(item, 'strong', statusNames[row.status], 'value');
      }
    }
    if (id && (!lastContextPoll || now - lastContextPoll >= 20_000)) {
      lastContextPoll = now;
      command({ type: 'session-metrics', id });
    }
    attachComposer();
  }

  async function retrieveQuota(manual, publish) {
    let timeout;
    try {
      const service = appProviders().find(value => typeof value.retrieveUserQuotaSummary === 'function');
      if (!service) throw new Error('Nguồn quota chưa sẵn sàng.');
      const reply = await Promise.race([
        service.retrieveUserQuotaSummary({}),
        new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Quota timeout')), 6000); })
      ]);
      if (destroyed || !current.telemetryEnabled || document.hidden) return;
      const groups = (reply?.response?.groups || []).slice(0, 12).map(group => ({
        displayName: group.displayName,
        buckets: (group.buckets || []).slice(0, 8).map(bucket => ({
          bucketId: bucket.bucketId, window: bucket.window, disabled: bucket.disabled,
          remainingFraction: bucket.remaining?.case === 'remainingFraction' ? bucket.remaining.value : bucket.remainingFraction,
          resetTimeMs: Number(bucket.resetTimeMs) || Number(bucket.resetTime?.seconds) * 1000 + Number(bucket.resetTime?.nanos || 0) / 1e6
        }))
      }));
      if (!groups.some(group => group.buckets.some(bucket => Number.isFinite(bucket.remainingFraction)))) throw new Error('Chưa có quota từ Antigravity.');
      retryQuotaAt = 0;
      const fingerprint = JSON.stringify(groups);
      const now = Date.now();
      if (publish && (manual || fingerprint !== publishedGroups || now - publishedAt >= 60_000)) {
        command({ type: 'quota-update', groups });
        publishedGroups = fingerprint;
        publishedAt = now;
      }
      notice.textContent = '';
      return groups;
    } catch {
      retryQuotaAt = Date.now() + 5000;
      if (!destroyed && current.telemetryEnabled) notice.textContent = 'Nguồn quota Antigravity chưa sẵn sàng.';
    } finally {
      clearTimeout(timeout);
      refreshButton.disabled = false;
    }
  }

  function refreshQuota(manual = false, publish = true) {
    if (destroyed || !current.telemetryEnabled || document.hidden || (!manual && Date.now() < retryQuotaAt)) return;
    if (manual) {
      notice.textContent = 'Đang làm mới…';
      refreshButton.disabled = true;
      if (publish) command({ type: 'quota-refresh' });
    }
    if (!quotaRequest) {
      quotaRequest = retrieveQuota(manual, publish).finally(() => { quotaRequest = null; });
    }
    return quotaRequest;
  }

  function tickQuota() {
    if (destroyed || document.hidden || !current.telemetryEnabled || !card.isConnected) return;
    renderQuota();
    command({ type: 'quota-refresh' });
    void refreshQuota();
  }
  refreshButton.addEventListener('click', () => void refreshQuota(true));

  function attachSidebarCard() {
    if (!current.telemetryEnabled || document.hidden) { card.remove(); return; }
    const button = document.querySelector('[data-testid="settings-button"], [aria-label="Settings"]');
    const sidebar = document.querySelector('[data-testid="sidebar"]');
    if (card.isConnected) return;
    if (button?.parentElement?.matches('aside,nav,[data-testid="sidebar"]')) button.before(card);
    else if (sidebar) sidebar.append(card);
    else if (button?.parentElement?.parentElement) button.parentElement.before(card);
  }

  function syncQuotaActivity() {
    clearInterval(quotaTimer);
    clearInterval(sessionTimer);
    attachSidebarCard();
    if (!current.telemetryEnabled || document.hidden || destroyed) {
      workingSession = '';
      attachComposer();
      if (!current.telemetryEnabled) { context = null; contextId = ''; lifecycle.clear(); publishedGroups = ''; renderContext(); }
      return;
    }
    sampleSessions();
    sessionTimer = setInterval(sampleSessions, 2_000);
    tickQuota();
    quotaTimer = setInterval(tickQuota, QUOTA_POLL_MS);
  }
  document.addEventListener('visibilitychange', syncQuotaActivity);

  // 10. Custom Settings Tab Integration
  function restoreContent() {
    for (const [node, previous] of originalChildren) {
      if (node.isConnected) { node.style.visibility = previous.visibility; node.inert = previous.inert; }
    }
    originalChildren.clear();
    for (const [button, selected] of selectedButtons) {
      if (button.isConnected) button.classList.toggle('bg-sidebar-secondary', selected);
    }
    selectedButtons.clear();
    header?.remove();
    header = null;
  }

  function leave(notify = true) {
    if (!active) return;
    active = false;
    lastBounds = '';
    tab?.classList.remove('bg-sidebar-secondary');
    tab?.removeAttribute('aria-current');
    restoreContent();
    if (notify) command({ type: 'settings-tab-close' });
  }

  function settingsAppearance() {
    const paneStyle = getComputedStyle(pane);
    const root = document.documentElement;
    const headingStyle = getComputedStyle(pane.querySelector('h1, h2') || pane);
    const color = (...names) => {
      for (const name of names) {
        const value = paneStyle.getPropertyValue(name).trim();
        if (value && CSS.supports('color', value)) return value;
        if (/^[\d.]+(?:deg)?\s+[\d.]+%\s+[\d.]+%$/.test(value)) return 'hsl(' + value + ')';
      }
    };
    const foreground = color('--foreground') || paneStyle.color;
    const red = Number(foreground.match(/^rgba?\(\s*(\d+)/)?.[1]);
    const scheme = root.dataset.theme || (root.classList.contains('dark') ? 'dark' : root.classList.contains('light') ? 'light' : '');
    const mode = ['dark', 'light'].includes(scheme) ? scheme
      : Number.isFinite(red) ? (red > 155 ? 'dark' : 'light')
        : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    return {
      mode,
      background: color('--background', '--popover'),
      foreground,
      muted: color('--muted-foreground', '--secondary-foreground'),
      border: color('--border', '--input'),
      accent: color('--accent-color', '--link', '--ring'),
      font: paneStyle.fontFamily,
      headingSize: Number.parseFloat(headingStyle.fontSize),
      headingWeight: headingStyle.fontWeight
    };
  }

  function bounds(notify = true) {
    if (!active || !modal?.isConnected || !pane?.isConnected) return;
    const r = pane.getBoundingClientRect(), m = modal.getBoundingClientRect();
    if (r.width < 240 || r.height < 220) return;
    const appearance = settingsAppearance();
    if (header) {
      const left = r.width < 440 ? 20 : 32;
      header.style.left = (r.left - m.left + left) + 'px';
      header.style.top = (r.top - m.top + 22) + 'px';
      header.style.width = Math.max(100, r.width - left - 60) + 'px';
      header.style.fontFamily = appearance.font;
      header.firstElementChild.style.fontSize = Math.min(26, Math.max(19, appearance.headingSize || 22)) + 'px';
      header.firstElementChild.style.fontWeight = appearance.headingWeight;
    }
    const presentation = {
      bounds: { x: r.left + 1, y: r.top + 82, width: r.width - 2, height: r.height - 89 },
      appearance
    };
    const key = JSON.stringify(presentation);
    if (key !== lastBounds) {
      lastBounds = key;
      if (notify) command({ type: 'settings-tab-bounds', ...presentation });
    }
    return presentation;
  }

  function activate() {
    if (active) return;
    active = true;
    for (const child of pane.children) {
      originalChildren.set(child, { visibility: child.style.visibility, inert: child.inert });
      child.style.visibility = 'hidden';
      child.inert = true;
    }
    for (const button of modal.querySelectorAll('[data-testid^="settings-nav-item-"]')) {
      if (button === tab) continue;
      selectedButtons.set(button, button.classList.contains('bg-sidebar-secondary'));
      button.classList.remove('bg-sidebar-secondary');
    }
    tab.classList.add('bg-sidebar-secondary');
    tab.setAttribute('aria-current', 'page');
    header = document.createElement('div');
    header.id = 'agc-custom-settings-heading';
    header.style.cssText = 'position:absolute;pointer-events:none;z-index:20;color:inherit;';
    const title = document.createElement('h2');
    title.textContent = 'Custom';
    title.style.cssText = 'font-size:24px;font-weight:500;line-height:1.3;font-family:inherit;margin:0 0 8px;';
    const description = document.createElement('p');
    description.textContent = 'Chủ đề, hình nền, âm thanh, sử dụng và bảo mật.';
    description.style.cssText = 'font-size:13px;line-height:1.5;color:var(--muted-foreground,#92929a);margin:0;';
    header.append(title, description);
    modal.append(header);
    const presentation = bounds(false);
    if (presentation) command({ type: 'settings-tab-open', ...presentation });
    else leave(false);
  }

  function nativeTabClick(event) {
    const button = event.target.closest?.('[data-testid^="settings-nav-item-"]');
    if (button && button !== tab) leave();
  }

  const resizer = new ResizeObserver(() => schedule());
  const appearanceObserver = new MutationObserver(schedule);

  function detach() {
    leave();
    if (modal) modal.removeEventListener('click', nativeTabClick, true);
    resizer.disconnect();
    appearanceObserver.disconnect();
    wrapper?.remove();
    wrapper = null;
    tab = null;
    modal = null;
    pane = null;
  }

  function scan() {
    scheduled = false;
    if (destroyed) return;
    attachSidebarCard();
    attachComposer();
    if (modal && !modal.isConnected) detach();
    const sidebar = document.querySelector('[role="dialog"][aria-label="Settings"] [data-testid="settings-sidebar"]');
    if (!sidebar) return;
    const found = sidebar.closest('[role="dialog"]');
    if (modal && found !== modal) detach();
    if (!tab?.isConnected) {
      const general = sidebar.querySelector('[data-testid="settings-nav-item-General"]'), split = sidebar.closest('[data-split-root]');
      const content = split && [...split.children].find(child => !child.contains(sidebar));
      if (!general || !content) return;
      modal = found;
      pane = content;
      wrapper = document.createElement('div');
      wrapper.className = general.parentElement.className;
      wrapper.dataset.agcOwned = 'settings-tab';
      tab = document.createElement('button');
      tab.type = 'button';
      tab.className = general.className;
      tab.classList.remove('bg-sidebar-secondary');
      tab.dataset.testid = 'settings-nav-item-Custom';
      tab.setAttribute('aria-label', 'Custom');
      const label = document.createElement('span');
      label.className = general.firstElementChild?.className || '';
      label.textContent = 'Custom';
      tab.append(label);
      tab.addEventListener('click', activate);
      wrapper.append(tab);
      general.parentElement.parentElement.append(wrapper);
      modal.addEventListener('click', nativeTabClick, true);
      resizer.observe(pane);
      resizer.observe(modal);
      for (const node of [document.documentElement, document.body, modal]) {
        appearanceObserver.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
      }
    }
    if (active) bounds();
  }

  function schedule() {
    if (!scheduled && !destroyed) {
      scheduled = true;
      requestAnimationFrame(() => {
        scan();
      });
    }
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('resize', schedule);

  window.__agcLeaveCustom = () => {
    const general = modal?.querySelector('[data-testid="settings-nav-item-General"]');
    leave();
    general?.click();
  };

  const onAsciiVisibility = () => {
    const w = current.wallpaper || {};
    if (document.hidden) stopAsciiLoop();
    else if (w.enabled && w.mode === 'ascii' && globalThis.__agcAsciiEngine) startAsciiLoop();
  };
  document.addEventListener('visibilitychange', onAsciiVisibility);

  const cleanup = () => {
    destroyed = true;
    stopAsciiLoop();
    document.removeEventListener('visibilitychange', onAsciiVisibility);
    clearInterval(quotaTimer);
    clearInterval(sessionTimer);
    contextChip.remove();
    removeComposerBeam();
    document.removeEventListener('visibilitychange', syncQuotaActivity);
    observer.disconnect();
    window.removeEventListener('resize', schedule);
    detach();
    wallpaper.remove();
    themeStyle.remove();
    card.remove();
    delete window.__agcSettingsBridge;
    delete window.__agcLeaveCustom;
    delete window.__agcCleanup;
  };

  window.__agcSettingsBridge = {
    update(next) {
      const toggle = current.telemetryEnabled !== next.telemetryEnabled;
      current = next;
      updateWallpaper();
      updateTheme();
      quota = next.quota;
      if (toggle) syncQuotaActivity();
      else if (current.telemetryEnabled && !document.hidden) renderQuota();
      schedule();
    },
    refreshQuota: () => refreshQuota(true, false),
    setQuota(snapshot) {
      const previous = new Map((quota?.sources || []).map(source => [source.source, source]));
      quota = { ...snapshot, sources: (snapshot?.sources || []).map(source => {
        const saved = previous.get(source.source);
        return saved?.observedAt > source.observedAt ? saved : source;
      }) };
      if (current.telemetryEnabled && !document.hidden) renderQuota();
    },
    setSessionMetrics(id, value) {
      if (!current.telemetryEnabled || id !== currentSessionId() || id !== contextId) return;
      context = value;
      renderContext();
    },
    cleanup
  };
  window.__agcCleanup = cleanup;

  updateWallpaper();
  updateTheme();
  syncQuotaActivity();
  scan();
  return { installed: true, version: 4 };
}
