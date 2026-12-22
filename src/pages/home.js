/**
 * Server-rendered terminal HTML views for Liftdaq.
 *
 * Pure ES module string templates with embedded CSS and inline SVG charts.
 * Zero external CDNs, zero client-side JavaScript (CSP forbids inline scripts).
 */

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeNum(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function formatPrice(value) {
  return safeNum(value, 0).toFixed(2);
}

function formatSigned(value, suffix = "") {
  const num = safeNum(value, 0);
  const sign = num > 0 ? "+" : "";
  return `${sign}${num.toFixed(2)}${suffix}`;
}

function formatTonnage(value) {
  const num = safeNum(value, 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M kg`;
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}K kg`;
  return `${Math.round(num).toLocaleString("en-US")} kg`;
}

function formatLastTraded(days) {
  if (days === null || days === undefined) return "NEVER";
  const n = Math.max(0, Math.floor(safeNum(days, 0)));
  if (n === 0) return "TODAY";
  if (n === 1) return "1d ago";
  return `${n}d ago`;
}

function formatShortDate(iso) {
  if (typeof iso !== "string" || iso.length < 10) return "";
  return iso.slice(5, 10); // MM-DD
}

function tickerHref(ticker, { isDemo = false } = {}) {
  const slug = encodeURIComponent(String(ticker.slug || ticker.symbol || "").replace(/^\$+/, "").toLowerCase());
  return isDemo ? `/ticker/${slug}?demo=1` : `/ticker/${slug}`;
}

function renderStatusBadge(status, { ipo = false } = {}) {
  if (ipo) {
    if (status === "NEVER LISTED") {
      return `<span class="badge badge-red">SUBSCRIPTION FAILED</span>`;
    }
    return `<span class="badge badge-cyan">IPO DAY</span>`;
  }

  switch (status) {
    case "DELISTED":
      return `<span class="badge badge-red">DELISTED</span>`;
    case "DELISTING WARNING":
      return `<span class="badge badge-amber">DELISTING WARNING</span>`;
    case "NEVER LISTED":
      return `<span class="badge badge-muted">NEVER LISTED</span>`;
    case "ALL-TIME HIGH":
      return `<span class="badge badge-green">ALL-TIME HIGH</span>`;
    default:
      return `<span class="badge badge-listed">LISTED</span>`;
  }
}

/**
 * Generates a compact inline SVG sparkline polyline from sampled closes.
 */
function renderSparkline(points, status, changePct) {
  if (!Array.isArray(points) || points.length < 2) return "";
  const clean = points.map((p) => safeNum(p, 100));
  const width = 108;
  const height = 26;
  const pad = 3;

  let min = clean[0];
  let max = clean[0];
  for (let i = 1; i < clean.length; i++) {
    if (clean[i] < min) min = clean[i];
    if (clean[i] > max) max = clean[i];
  }
  const flat = max === min;
  const span = flat ? 1 : max - min;
  const stepX = (width - pad * 2) / (clean.length - 1);

  const coords = new Array(clean.length);
  for (let i = 0; i < clean.length; i++) {
    const x = (pad + i * stepX).toFixed(1);
    const y = flat
      ? (height / 2).toFixed(1)
      : (height - pad - ((clean[i] - min) / span) * (height - pad * 2)).toFixed(1);
    coords[i] = `${x},${y}`;
  }

  let color = "#22c55e";
  if (status === "DELISTED" || status === "DELISTING WARNING") {
    color = status === "DELISTED" ? "#ef4444" : "#f59e0b";
  } else if (status === "NEVER LISTED") {
    color = "#526173";
  } else if (safeNum(changePct, 0) < 0) {
    color = "#ef4444";
  }

  const lastX = (pad + (clean.length - 1) * stepX).toFixed(1);
  const lastY = flat
    ? (height / 2).toFixed(1)
    : (height - pad - ((clean[clean.length - 1] - min) / span) * (height - pad * 2)).toFixed(1);

  return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" points="${coords.join(" ")}" /><circle cx="${lastX}" cy="${lastY}" r="2" fill="${color}" /></svg>`;
}

/**
 * Generates a full-width inline SVG weekly OHLC candlestick chart with volume bars.
 * Safely handles 4..26 points and flat/zero-volume series without NaN.
 */
function renderCandlestickChart(series = [], symbol = "") {
  if (!Array.isArray(series) || series.length === 0) {
    return `<div class="chart-empty">No weekly price data available for ${escapeHtml(symbol)}.</div>`;
  }

  const width = 820;
  const height = 340;
  const padLeft = 58;
  const padRight = 18;
  const padTop = 22;
  const priceHeight = 200;
  const gap = 22;
  const volTop = padTop + priceHeight + gap;
  const volHeight = 56;
  const plotW = width - padLeft - padRight;

  const clean = series.map((pt) => {
    const open = safeNum(pt?.open, 100);
    const close = safeNum(pt?.close, open);
    const high = Math.max(open, close, safeNum(pt?.high, Math.max(open, close)));
    const low = Math.min(open, close, safeNum(pt?.low, Math.min(open, close)));
    const sets = Math.max(0, safeNum(pt?.sets, 0));
    const listed = pt?.listed !== false;
    const weekStart = typeof pt?.weekStart === "string" ? pt.weekStart : "";
    return { open, high, low, close, sets, listed, weekStart };
  });

  let minPrice = clean[0].low;
  let maxPrice = clean[0].high;
  let maxVol = 0;
  for (const pt of clean) {
    if (pt.low < minPrice) minPrice = pt.low;
    if (pt.high > maxPrice) maxPrice = pt.high;
    if (pt.sets > maxVol) maxVol = pt.sets;
  }

  if (maxPrice === minPrice) {
    const pad = Math.max(2, maxPrice * 0.06);
    minPrice = Math.max(0, minPrice - pad);
    maxPrice = maxPrice + pad;
  } else {
    const pad = (maxPrice - minPrice) * 0.1;
    minPrice = Math.max(0, minPrice - pad);
    maxPrice = maxPrice + pad;
  }

  const priceSpan = maxPrice - minPrice || 1;
  const yPrice = (val) => padTop + priceHeight - ((val - minPrice) / priceSpan) * priceHeight;
  const slotW = plotW / clean.length;
  const bodyW = Math.max(4, Math.min(22, slotW * 0.58));

  // Price gridlines (4 levels: max, 2/3, 1/3, min).
  const gridLevels = [0, 0.333, 0.667, 1];
  const gridSvg = gridLevels
    .map((ratio) => {
      const val = maxPrice - ratio * (maxPrice - minPrice);
      const y = (padTop + ratio * priceHeight).toFixed(1);
      return `<line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="#192330" stroke-width="1" stroke-dasharray="${ratio === 1 ? "" : "3,4"}" /><text x="${padLeft - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10">${val.toFixed(1)}</text>`;
    })
    .join("");

  // Baseline 100 reference line if visible in range.
  let baselineSvg = "";
  if (minPrice <= 100 && maxPrice >= 100) {
    const y100 = yPrice(100).toFixed(1);
    baselineSvg = `<line x1="${padLeft}" y1="${y100}" x2="${width - padRight}" y2="${y100}" stroke="#334155" stroke-width="1" stroke-dasharray="2,2" />`;
  }

  // Candlesticks + volume bars.
  const candlesSvg = clean
    .map((pt, idx) => {
      const cx = padLeft + idx * slotW + slotW / 2;
      const xBody = cx - bodyW / 2;
      const isUp = pt.close >= pt.open;
      const color = !pt.listed ? "#3e4c5e" : isUp ? "#22c55e" : "#ef4444";

      const yHigh = yPrice(pt.high);
      const yLow = yPrice(pt.low);
      const yOpen = yPrice(pt.open);
      const yClose = yPrice(pt.close);
      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(2, Math.abs(yClose - yOpen));

      const volBarH = maxVol > 0 ? Math.max(pt.sets > 0 ? 2 : 0, (pt.sets / maxVol) * volHeight) : 0;
      const volY = volTop + volHeight - volBarH;
      const volFill = !pt.listed ? "rgba(62,76,94,0.35)" : isUp ? "rgba(34,197,94,0.45)" : "rgba(239,68,68,0.45)";

      const titleText = `${pt.weekStart || `W${idx + 1}`}: O ${pt.open.toFixed(2)} H ${pt.high.toFixed(2)} L ${pt.low.toFixed(2)} C ${pt.close.toFixed(2)} (${pt.sets} sets)`;

      const candleShape = pt.listed
        ? `<line x1="${cx.toFixed(1)}" y1="${yHigh.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yLow.toFixed(1)}" stroke="${color}" stroke-width="1.3" /><rect x="${xBody.toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bodyH.toFixed(1)}" fill="${isUp ? "rgba(34,197,94,0.85)" : "rgba(239,68,68,0.85)"}" stroke="${color}" stroke-width="0.8" />`
        : `<line x1="${xBody.toFixed(1)}" y1="${yClose.toFixed(1)}" x2="${(xBody + bodyW).toFixed(1)}" y2="${yClose.toFixed(1)}" stroke="${color}" stroke-width="2" />`;

      const volRect =
        volBarH > 0
          ? `<rect x="${xBody.toFixed(1)}" y="${volY.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${volBarH.toFixed(1)}" fill="${volFill}" />`
          : "";

      return `<g><title>${escapeHtml(titleText)}</title>${candleShape}${volRect}</g>`;
    })
    .join("");

  // Volume section label and separator.
  const volAxisSvg = `<line x1="${padLeft}" y1="${volTop + volHeight}" x2="${width - padRight}" y2="${volTop + volHeight}" stroke="#1d2835" stroke-width="1" /><text x="${padLeft - 8}" y="${volTop + 10}" text-anchor="end" fill="#526173" font-size="9">SETS</text><text x="${padLeft - 8}" y="${volTop + volHeight}" text-anchor="end" fill="#526173" font-size="9">${maxVol}</text>`;

  // X-axis date ticks (up to 6 evenly spaced).
  const tickCount = Math.min(clean.length, 6);
  const tickIndices = new Set();
  for (let i = 0; i < tickCount; i++) {
    tickIndices.add(Math.round((i * (clean.length - 1)) / Math.max(1, tickCount - 1)));
  }
  const xLabelsSvg = [...tickIndices]
    .map((idx) => {
      const cx = (padLeft + idx * slotW + slotW / 2).toFixed(1);
      const label = formatShortDate(clean[idx].weekStart) || `W${idx + 1}`;
      return `<text x="${cx}" y="${height - 14}" text-anchor="middle" fill="#64748b" font-size="10">${escapeHtml(label)}</text>`;
    })
    .join("");

  return `<svg class="candle-svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escapeHtml(symbol)} weekly candlestick chart">
    ${gridSvg}
    ${baselineSvg}
    ${candlesSvg}
    ${volAxisSvg}
    ${xLabelsSvg}
  </svg>`;
}

const TERMINAL_CSS = `
  :root {
    --bg: #05070a;
    --panel: #0a0f14;
    --panel-alt: #0f161e;
    --border: #1d2835;
    --border-bright: #2c3c4f;
    --text: #e6edf5;
    --muted: #8b99ac;
    --dim: #5d6c80;
    --green: #22c55e;
    --green-bg: rgba(34, 197, 94, 0.1);
    --red: #ef4444;
    --red-bg: rgba(239, 68, 68, 0.12);
    --amber: #f59e0b;
    --amber-bg: rgba(245, 158, 11, 0.12);
    --cyan: #38bdf8;
    --cyan-bg: rgba(56, 189, 248, 0.12);
    --font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  }

  * { box-sizing: border-box; }

  html, body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--text);
    font-family: var(--font-mono);
    font-size: 13px;
    line-height: 1.5;
    -webkit-font-smoothing: antialiased;
    min-height: 100%;
    overflow-x: hidden;
  }

  a { color: inherit; text-decoration: none; }

  .num { font-variant-numeric: tabular-nums; }
  .up { color: var(--green); }
  .down { color: var(--red); }
  .amber { color: var(--amber); }
  .cyan { color: var(--cyan); }
  .muted { color: var(--muted); }

  /* Ticker tape */
  .ticker-bar {
    position: sticky;
    top: 0;
    z-index: 20;
    overflow: hidden;
    background: #030406;
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    height: 32px;
    display: flex;
    align-items: center;
  }

  .ticker-track {
    display: inline-flex;
    align-items: center;
    gap: 26px;
    padding-left: 24px;
    animation: ticker-scroll 38s linear infinite;
  }

  .ticker-bar:hover .ticker-track { animation-play-state: paused; }

  @keyframes ticker-scroll {
    from { transform: translateX(0); }
    to { transform: translateX(-50%); }
  }

  @media (prefers-reduced-motion: reduce) {
    .ticker-track { animation: none; }
    .ticker-bar { overflow-x: auto; }
  }

  .ticker-item {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 11px;
    letter-spacing: 0.04em;
  }

  .ticker-sym { font-weight: 700; color: var(--text); }
  .ticker-flag {
    font-weight: 700;
    padding: 0 4px;
    font-size: 10px;
    border: 1px solid rgba(239, 68, 68, 0.45);
    background: var(--red-bg);
    color: var(--red);
  }
  .ticker-flag.nl {
    border-color: var(--border-bright);
    background: var(--panel-alt);
    color: var(--muted);
  }

  /* Shell & Header */
  .shell {
    max-width: 1180px;
    margin: 0 auto;
    padding: 18px 18px 44px;
  }

  .topbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 14px 18px;
    background: var(--panel);
    border: 1px solid var(--border);
    margin-bottom: 14px;
  }

  .brand {
    display: flex;
    align-items: baseline;
    gap: 12px;
  }

  .brand-mark {
    font-size: 20px;
    font-weight: 800;
    letter-spacing: 0.14em;
    color: var(--text);
  }

  .brand-mark span { color: var(--amber); }

  .brand-sub {
    font-size: 11px;
    color: var(--muted);
    letter-spacing: 0.07em;
    text-transform: uppercase;
  }

  .nav-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .nav-link {
    display: inline-flex;
    align-items: center;
    padding: 6px 10px;
    font-size: 11px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
    border: 1px solid transparent;
  }

  .nav-link:hover, .nav-link.active {
    color: var(--text);
    border-color: var(--border-bright);
    background: var(--panel-alt);
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.06em;
    border: 1px solid var(--border-bright);
    background: var(--panel-alt);
    color: var(--muted);
    text-transform: uppercase;
    white-space: nowrap;
  }

  .badge-amber {
    border-color: rgba(245, 158, 11, 0.45);
    background: var(--amber-bg);
    color: var(--amber);
  }

  .badge-green {
    border-color: rgba(34, 197, 94, 0.45);
    background: var(--green-bg);
    color: var(--green);
  }

  .badge-red {
    border-color: rgba(239, 68, 68, 0.5);
    background: var(--red-bg);
    color: var(--red);
  }

  .badge-cyan {
    border-color: rgba(56, 189, 248, 0.45);
    background: var(--cyan-bg);
    color: var(--cyan);
  }

  .badge-listed {
    border-color: var(--border-bright);
    background: rgba(148, 163, 184, 0.08);
    color: var(--text);
  }

  .badge-muted {
    border-color: var(--border);
    background: #080c11;
    color: var(--dim);
  }

  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--green);
    display: inline-block;
  }

  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 7px 14px;
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    border: 1px solid var(--amber);
    background: var(--amber);
    color: #090b0f;
    cursor: pointer;
    white-space: nowrap;
  }

  .btn:hover { opacity: 0.88; }

  .btn-ghost {
    border-color: var(--border-bright);
    background: transparent;
    color: var(--text);
  }

  .btn-ghost:hover {
    border-color: var(--amber);
    color: var(--amber);
    opacity: 1;
  }

  /* Mode Banner */
  .mode-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px;
    border: 1px solid var(--border);
    background: var(--panel);
    margin-bottom: 14px;
    font-size: 11px;
  }

  .mode-banner.demo {
    border-color: rgba(245, 158, 11, 0.45);
    background: rgba(245, 158, 11, 0.06);
  }

  .mode-banner.live {
    border-color: rgba(34, 197, 94, 0.4);
    background: rgba(34, 197, 94, 0.05);
  }

  .mode-banner.ipo {
    border-color: rgba(56, 189, 248, 0.45);
    background: rgba(56, 189, 248, 0.07);
  }

  .mode-banner-left {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .mode-banner a.inline-link {
    color: var(--amber);
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  /* Panels & Hero */
  .hero {
    display: grid;
    grid-template-columns: 1.55fr 1fr;
    gap: 14px;
    margin-bottom: 14px;
  }

  .panel {
    background: var(--panel);
    border: 1px solid var(--border);
    min-width: 0;
  }

  .panel-pad { padding: 20px; }

  .panel-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px;
    border-bottom: 1px solid var(--border);
    background: #080c11;
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .panel-head strong { color: var(--text); }

  .kicker {
    font-size: 11px;
    letter-spacing: 0.1em;
    color: var(--amber);
    text-transform: uppercase;
    margin-bottom: 10px;
  }

  h1 {
    font-family: var(--font-sans);
    font-size: clamp(24px, 3.4vw, 36px);
    line-height: 1.12;
    letter-spacing: -0.025em;
    margin: 0 0 12px;
    color: #f8fafc;
    font-weight: 700;
  }

  h2 {
    font-family: var(--font-sans);
    font-size: 17px;
    margin: 22px 0 8px;
    color: #f1f5f9;
  }

  .hero-copy {
    color: var(--muted);
    margin: 0 0 16px;
    max-width: 64ch;
    font-size: 13px;
  }

  .hero-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .kpi-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 1px;
    background: var(--border);
    height: 100%;
  }

  .kpi-cell {
    background: var(--panel);
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }

  .kpi-label {
    font-size: 10px;
    color: var(--dim);
    letter-spacing: 0.09em;
    text-transform: uppercase;
    margin-bottom: 4px;
  }

  .kpi-val {
    font-size: 19px;
    font-weight: 700;
    color: var(--text);
  }

  .kpi-sub {
    font-size: 11px;
    color: var(--muted);
    margin-top: 2px;
  }

  /* Market Table */
  .table-wrap {
    width: 100%;
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12px;
    min-width: 820px;
  }

  thead th {
    text-align: left;
    padding: 10px 8px;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--dim);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
  }

  thead th:first-child, tbody td:first-child { padding-left: 12px; }
  thead th:last-child, tbody td:last-child { padding-right: 12px; }

  thead th.r, tbody td.r { text-align: right; }

  tbody tr {
    border-bottom: 1px solid rgba(29, 40, 53, 0.72);
  }

  tbody tr:last-child { border-bottom: none; }
  tbody tr:hover { background: rgba(255, 255, 255, 0.025); }

  tbody tr.row-delisted {
    background: rgba(239, 68, 68, 0.06);
  }

  tbody tr.row-never {
    opacity: 0.78;
  }

  tbody td {
    padding: 11px 8px;
    vertical-align: middle;
    white-space: nowrap;
  }

  tbody td:nth-child(2):not(.num) {
    white-space: normal;
    min-width: 140px;
    max-width: 210px;
  }

  .sym-link {
    font-weight: 700;
    font-size: 13px;
    color: var(--text);
    text-decoration: underline;
    text-decoration-color: rgba(245, 158, 11, 0.4);
    text-underline-offset: 3px;
  }

  .sym-link:hover {
    color: var(--amber);
    text-decoration-color: var(--amber);
  }

  .name-sub {
    display: block;
    font-size: 10px;
    color: var(--dim);
    letter-spacing: 0.05em;
    line-height: 1.3;
    overflow-wrap: break-word;
  }

  .spark { display: block; margin-left: auto; width: 82px; height: auto; }

  /* Earnings Wire */
  .alerts-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .alert-item {
    display: grid;
    grid-template-columns: 74px 96px 1fr;
    gap: 12px;
    align-items: baseline;
    padding: 11px 16px;
    border-bottom: 1px solid rgba(29, 40, 53, 0.72);
    font-size: 12px;
  }

  .alert-item:last-child { border-bottom: none; }

  .alert-sev {
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .alert-sev.alert { color: var(--red); }
  .alert-sev.warn { color: var(--amber); }
  .alert-sev.info { color: var(--cyan); }

  /* Detail page */
  .back-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11px;
    color: var(--muted);
    letter-spacing: 0.06em;
    text-transform: uppercase;
    margin-bottom: 12px;
  }
  .back-link:hover { color: var(--amber); }

  .detail-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: flex-end;
    gap: 16px;
    padding: 18px 20px;
    border-bottom: 1px solid var(--border);
  }

  .detail-price-box { text-align: right; }
  .detail-price { font-size: 32px; font-weight: 700; line-height: 1.1; }
  .detail-chg { font-size: 12px; margin-top: 4px; }

  .chart-wrap {
    padding: 12px 14px 6px;
    background: #070b10;
    border-bottom: 1px solid var(--border);
    overflow-x: auto;
  }

  .candle-svg {
    display: block;
    min-width: 520px;
    max-width: 100%;
    height: auto;
  }

  .chart-empty {
    padding: 40px 20px;
    text-align: center;
    color: var(--muted);
  }

  .stats-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 1px;
    background: var(--border);
  }

  .stat-cell {
    background: var(--panel);
    padding: 14px 16px;
  }

  .stat-label {
    font-size: 10px;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.08em;
    margin-bottom: 4px;
  }

  .stat-val {
    font-size: 16px;
    font-weight: 700;
  }

  .footnote {
    padding: 12px 16px;
    font-size: 11px;
    color: var(--dim);
    border-top: 1px solid var(--border);
    background: #080c11;
  }

  /* Privacy prose */
  .prose {
    max-width: 78ch;
    color: #cbd5e1;
    font-family: var(--font-sans);
    font-size: 14px;
    line-height: 1.65;
  }
  .prose p { margin: 0 0 12px; }
  .prose ul { margin: 0 0 14px; padding-left: 20px; }
  .prose li { margin-bottom: 6px; }
  .prose code {
    font-family: var(--font-mono);
    font-size: 12px;
    background: var(--panel-alt);
    border: 1px solid var(--border);
    padding: 1px 5px;
    color: var(--amber);
  }

  /* Footer */
  .footer {
    margin-top: 18px;
    padding: 14px 16px;
    border: 1px solid var(--border);
    background: var(--panel);
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    font-size: 11px;
    color: var(--dim);
  }

  .footer-links {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
  }

  .footer-links a:hover { color: var(--amber); }

  /* Notice / 404 */
  .center-shell {
    max-width: 720px;
    margin: 56px auto;
    padding: 0 18px;
  }

  .notice-details {
    margin: 14px 0 0;
    padding-left: 18px;
    color: var(--muted);
    font-size: 12px;
  }

  .notice-details li { margin-bottom: 6px; }

  /* Bailout action forms */
  .bailout-form {
    margin: 0;
    display: inline-block;
  }

  .status-stack {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 5px;
  }

  .btn-bailout {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 3px 7px;
    font-family: var(--font-mono);
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    border: 1px solid rgba(245, 158, 11, 0.55);
    background: rgba(245, 158, 11, 0.12);
    color: var(--amber);
    cursor: pointer;
    white-space: nowrap;
  }

  .btn-bailout:hover {
    background: var(--amber);
    color: #090b0f;
  }

  .btn-bailout-lg {
    padding: 7px 14px;
    font-size: 11px;
    letter-spacing: 0.07em;
  }

  table .status-stack {
    gap: 4px;
  }

  table .btn-bailout {
    padding: 2px 5px;
    font-size: 8.5px;
    letter-spacing: 0.03em;
  }

  /* Post-close recap */
  .alert-item.recap {
    background: rgba(34, 197, 94, 0.06);
    border-bottom: 1px solid rgba(34, 197, 94, 0.28);
  }

  .recap-meta {
    display: block;
    font-size: 11px;
    color: var(--muted);
    margin-top: 2px;
  }

  .exercise-list {
    list-style: none;
    margin: 14px 0 0;
    padding: 0;
    border: 1px solid var(--border);
    background: #080c11;
  }

  .exercise-list li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-bottom: 1px solid rgba(29, 40, 53, 0.72);
    font-size: 12px;
  }

  .exercise-list li:last-child { border-bottom: none; }

  .routine-meta-box {
    margin-top: 14px;
    padding: 12px 14px;
    border: 1px solid var(--border);
    background: #080c11;
    font-size: 12px;
    color: var(--muted);
  }

  .routine-meta-box strong { color: var(--text); }

  /* Shareholder card */
  .card-svg-wrap {
    padding: 16px;
    background: #030406;
    border-bottom: 1px solid var(--border);
    text-align: center;
  }

  .card-svg-wrap svg {
    width: 100%;
    max-width: 960px;
    height: auto;
    display: inline-block;
    border: 1px solid var(--border-bright);
  }

  .copy-row {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .copy-input {
    flex: 1 1 280px;
    min-width: 0;
    padding: 7px 10px;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--text);
    background: #05080c;
    border: 1px solid var(--border-bright);
  }

  /* Analysis desk */
  .ticker-tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: #080c11;
  }

  .ticker-tab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 5px 10px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.05em;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
  }

  .ticker-tab:hover {
    border-color: var(--border-bright);
    color: var(--text);
  }

  .ticker-tab.active {
    border-color: var(--amber);
    background: rgba(245, 158, 11, 0.14);
    color: var(--amber);
  }

  .analysis-svg {
    display: block;
    min-width: 520px;
    max-width: 100%;
    height: auto;
  }

  @media (max-width: 900px) {
    .hero { grid-template-columns: 1fr; }
    .stats-grid { grid-template-columns: repeat(2, 1fr); }
    .alert-item { grid-template-columns: 1fr; gap: 4px; }
    .detail-price-box { text-align: left; }
  }
`;

function renderLayout({ title, tickerBar = "", body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="Liftdaq — Personal Muscle Exchange. Equity terminal for Hevy training data." />
  <title>${escapeHtml(title)}</title>
  <style>${TERMINAL_CSS}</style>
</head>
<body>
${tickerBar}
${body}
</body>
</html>`;
}

function renderTickerTape(tickers, { isDemo = false, ipo = false } = {}) {
  const items = tickers
    .map((t) => {
      const chg = safeNum(t.changePct, 0);
      const cls = t.status === "DELISTED" ? "down" : t.status === "NEVER LISTED" ? "muted" : chg >= 0 ? "up" : "down";
      let flag = "";
      if (ipo && t.status === "NEVER LISTED") {
        flag = `<span class="ticker-flag">UNALLOCATED</span>`;
      } else if (t.status === "DELISTED") {
        flag = `<span class="ticker-flag">DELISTED</span>`;
      } else if (t.status === "NEVER LISTED") {
        flag = `<span class="ticker-flag nl">UNLISTED</span>`;
      }
      return `<a class="ticker-item" href="${escapeHtml(tickerHref(t, { isDemo }))}"><span class="ticker-sym">${escapeHtml(t.symbol)}</span><span class="num">${formatPrice(t.price)}</span><span class="num ${cls}">${formatSigned(chg, "%")}</span>${flag}</a>`;
    })
    .join("");

  return `<div class="ticker-bar" aria-label="Muscle group ticker tape"><div class="ticker-track">${items}${items}</div></div>`;
}

function renderHeader({ connected = false, isDemo = false, activePage = "market" } = {}) {
  const marketActive = activePage === "market" ? " active" : "";
  const cardActive = activePage === "card" ? " active" : "";
  const analysisActive = activePage === "analysis" ? " active" : "";
  const privacyActive = activePage === "privacy" ? " active" : "";
  const demoSuffix = isDemo ? "?demo=1" : "";

  const feedToggle = isDemo
    ? connected
      ? `<a class="nav-link" href="/">Live feed</a>`
      : `<a class="nav-link active" href="/?demo=1">Demo feed</a>`
    : `<a class="nav-link" href="/?demo=1">Demo feed</a>`;

  const authControls = connected
    ? `<span class="badge badge-green"><span class="dot"></span>Connected</span><a class="nav-link" href="/oauth/logout">Logout</a>`
    : `<a class="btn" href="/oauth/authorize">Connect Hevy</a>`;

  return `<header class="topbar">
    <div class="brand">
      <a class="brand-mark" href="/">LIFT<span>DAQ</span></a>
      <span class="brand-sub">Personal Muscle Exchange</span>
    </div>
    <nav class="nav-actions" aria-label="Primary">
      <a class="nav-link${marketActive}" href="/${demoSuffix}">Market</a>
      <a class="nav-link${cardActive}" href="/card${demoSuffix}">Card</a>
      <a class="nav-link${analysisActive}" href="/analysis${demoSuffix}">Analysis</a>
      ${feedToggle}
      <a class="nav-link${privacyActive}" href="/privacy">Privacy</a>
      ${authControls}
    </nav>
  </header>`;
}

function renderFooter() {
  return `<footer class="footer">
    <div><strong>Not financial advice. Your calves are not a security.</strong></div>
    <div>Index = 100 &times; (0.65 &times; 4W avg + 0.35 &times; week score) / baseline &middot; Mon&ndash;Sun UTC.</div>
    <div class="footer-links">
      <a href="/">Market</a>
      <a href="/card">Card</a>
      <a href="/analysis">Analysis</a>
      <a href="/?demo=1">Demo feed</a>
      <a href="/privacy">Privacy</a>
      <a href="/health">Health</a>
    </div>
  </footer>`;
}

function isBailoutEligible(ticker) {
  return Boolean(ticker && (ticker.status === "DELISTED" || ticker.status === "DELISTING WARNING"));
}

function renderBailoutForm(ticker, { isDemo = false, large = false } = {}) {
  if (!isBailoutEligible(ticker)) return "";
  const slug = encodeURIComponent(String(ticker.slug || ticker.symbol || "").replace(/^\$+/, "").toLowerCase());
  const action = isDemo ? `/bailout/${slug}?demo=1` : `/bailout/${slug}`;
  const label = isDemo
    ? "Central Bank Bailout (simulated)"
    : large
      ? "Central Bank Bailout (writes routine to Hevy)"
      : "Central Bank Bailout (writes routine)";
  const btnCls = large ? "btn-bailout btn-bailout-lg" : "btn-bailout";
  const hiddenDemo = isDemo ? `<input type="hidden" name="demo" value="1" />` : "";
  return `<form class="bailout-form" method="post" action="${escapeHtml(action)}">${hiddenDemo}<button class="${btnCls}" type="submit">${escapeHtml(label)}</button></form>`;
}

function renderModeBanner({ isDemo, isIpo, connected, generatedAt, workoutCount, truncated }) {
  const updated = typeof generatedAt === "string" && generatedAt.length >= 16 ? generatedAt.slice(0, 16).replace("T", " ") + " UTC" : "";

  if (isDemo) {
    return `<div class="mode-banner demo">
      <div class="mode-banner-left">
        <span class="badge badge-amber">DEMO FEED</span>
        <span>Synthetic 26-week training log (${escapeHtml(workoutCount)} workouts). Numbers are deterministic fiction.</span>
      </div>
      <div>${connected ? `<a class="inline-link" href="/">Switch to your live feed</a>` : `<a class="inline-link" href="/oauth/authorize">Connect Hevy for live data</a>`}</div>
    </div>`;
  }

  if (isIpo) {
    return `<div class="mode-banner ipo">
      <div class="mode-banner-left">
        <span class="badge badge-cyan">IPO DAY</span>
        <span>Live feed active (workouts logged: ${escapeHtml(workoutCount)}). Log 3+ to exit IPO allocation.</span>
      </div>
      <div><a class="inline-link" href="/?refresh=1">Refresh feed</a> &middot; <a class="inline-link" href="/?demo=1">Demo feed</a></div>
    </div>`;
  }

  return `<div class="mode-banner live">
    <div class="mode-banner-left">
      <span class="badge badge-green">LIVE FEED</span>
      <span>Your Hevy data &middot; ${escapeHtml(workoutCount)} workouts${truncated ? " (latest 300 indexed)" : ""}${updated ? ` &middot; updated ${escapeHtml(updated)}` : ""}.</span>
    </div>
    <div><a class="inline-link" href="/?refresh=1">Refresh</a></div>
  </div>`;
}

function renderRecapItem(recap, { isDemo = false } = {}) {
  if (!recap || typeof recap !== "object") return "";
  const demoFlag = Boolean(recap.demo || isDemo);
  const sym = typeof recap.topTicker === "string" && recap.topTicker ? recap.topTicker : "";
  const symSlug = sym ? encodeURIComponent(sym.replace(/^\$+/, "").toLowerCase()) : "";
  const symLink = sym
    ? `<a class="sym-link" href="${escapeHtml(demoFlag ? `/ticker/${symSlug}?demo=1` : `/ticker/${symSlug}`)}">${escapeHtml(sym)}</a>`
    : `<span class="muted">WIRE</span>`;
  const sets = safeNum(recap.totalSets, 0);
  const tonnage = formatTonnage(safeNum(recap.tonnageKg, 0));
  const title = recap.title ? String(recap.title) : "Workout";
  const date = recap.date ? String(recap.date) : "";
  const headline = recap.headline ? String(recap.headline) : `Closing bell: ${sets} sets recorded.`;
  const badgeText = demoFlag ? "POST-CLOSE RECAP · DEMO" : "POST-CLOSE RECAP";

  return `<li class="alert-item recap">
    <span class="alert-sev" style="color:var(--green);">${escapeHtml(badgeText)}</span>
    ${symLink}
    <span>
      <strong>${escapeHtml(headline)}</strong>
      <span class="recap-meta">${escapeHtml(title)}${date ? ` &middot; ${escapeHtml(date)}` : ""} &middot; ${sets} non-warmup sets &middot; ${escapeHtml(tonnage)}</span>
    </span>
  </li>`;
}

function renderAlertsList(alerts, { isDemo = false, recap = null, emptyText = "Wire quiet. No compliance filings or anomalies this week." } = {}) {
  const recapHtml = renderRecapItem(recap, { isDemo });
  const hasAlerts = Array.isArray(alerts) && alerts.length > 0;
  if (!hasAlerts && !recapHtml) {
    return `<div class="panel-pad muted" style="font-size:12px;">${escapeHtml(emptyText)}</div>`;
  }

  const rows = hasAlerts
    ? alerts
        .map((a) => {
          const sev = a.severity === "alert" || a.severity === "warn" ? a.severity : "info";
          const symSlug = encodeURIComponent(String(a.symbol || "").replace(/^\$+/, "").toLowerCase());
          const symHref = symSlug ? (isDemo ? `/ticker/${symSlug}?demo=1` : `/ticker/${symSlug}`) : "#";
          return `<li class="alert-item">
        <span class="alert-sev ${sev}">${escapeHtml(sev.toUpperCase())}</span>
        <a class="sym-link" href="${escapeHtml(symHref)}">${escapeHtml(a.symbol)}</a>
        <span>${escapeHtml(a.text)}</span>
      </li>`;
        })
        .join("\n")
    : "";

  return `<ul class="alerts-list">\n${recapHtml ? `${recapHtml}\n` : ""}${rows}\n</ul>`;
}

/**
 * Renders the main Liftdaq terminal market board (demo, live, or IPO).
 */
export function renderHomePage(market, options = {}) {
  const isDemo = market.mode === "demo";
  const isIpo = !isDemo && Boolean(market.ipo);
  const connected = Boolean(options.connected);
  const recap = options.recap || null;
  const tickers = Array.isArray(market.tickers) ? market.tickers : [];
  const alerts = Array.isArray(market.alerts) ? market.alerts : [];

  const activeCount = tickers.filter((t) => t.status === "LISTED" || t.status === "ALL-TIME HIGH").length;
  const delistedCount = tickers.filter((t) => t.status === "DELISTED").length;
  const weeklySets = tickers.reduce((sum, t) => sum + safeNum(t.volumeSets, 0), 0);
  const weeklyTonnage = tickers.reduce((sum, t) => sum + safeNum(t.tonnageKg, 0), 0);

  let heroBlock;
  if (isIpo) {
    heroBlock = `<section class="panel panel-pad" style="margin-bottom:14px;border-color:rgba(56,189,248,0.45);">
      <div class="kicker cyan">LFDQ // Initial Public Offering</div>
      <h1>IPO DAY &mdash; your muscles are going public</h1>
      <p class="hero-copy">
        Workouts on file: ${escapeHtml(market.workoutCount)}. Tickers with non-warmup volume
        are marked <strong>IPO DAY</strong> with initial allocation pricing. Untrained tickers show
        <strong>SUBSCRIPTION FAILED</strong> &mdash; zero allocation. The underwriters are disappointed.
      </p>
      <div class="hero-actions">
        <a class="btn" href="/?refresh=1">Refresh After Logging</a>
        <a class="btn btn-ghost" href="/?demo=1">View Demo Feed</a>
      </div>
    </section>`;
  } else if (isDemo && !connected) {
    heroBlock = `<section class="hero">
      <div class="panel panel-pad">
        <div class="kicker">NYSE / LFDQ // Demo Preview</div>
        <h1>Your calves have been delisted.</h1>
        <p class="hero-copy">
          Liftdaq prices your Hevy workout history as an equity exchange. Eight muscle-group indices,
          weekly OHLC candles, detraining decay, and compliance filings when holdings go idle.
          Connect Hevy to price your own training log.
        </p>
        <div class="hero-actions">
          <a class="btn" href="/oauth/authorize">Connect Hevy</a>
          <a class="btn btn-ghost" href="/ticker/calves?demo=1">Inspect $CALVES</a>
        </div>
      </div>
      <div class="panel">
        <div class="kpi-grid">
          <div class="kpi-cell">
            <div class="kpi-label">Feed Mode</div>
            <div class="kpi-val amber" style="font-size:15px;">DEMO FEED</div>
            <div class="kpi-sub">Synthetic sample tape</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Workouts Indexed</div>
            <div class="kpi-val num">${escapeHtml(market.workoutCount)}</div>
            <div class="kpi-sub">26-week window</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Active Listings</div>
            <div class="kpi-val num up">${activeCount} / ${tickers.length}</div>
            <div class="kpi-sub">${delistedCount} delisted</div>
          </div>
          <div class="kpi-cell">
            <div class="kpi-label">Weekly Volume</div>
            <div class="kpi-val num">${weeklySets} sets</div>
            <div class="kpi-sub">${escapeHtml(formatTonnage(weeklyTonnage))}</div>
          </div>
        </div>
      </div>
    </section>`;
  } else {
    heroBlock = `<section class="panel" style="margin-bottom:14px;">
      <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));">
        <div class="kpi-cell">
          <div class="kpi-label">Exchange Mode</div>
          <div class="kpi-val ${isDemo ? "amber" : "up"}" style="font-size:15px;">${isDemo ? "DEMO FEED" : "LIVE FEED"}</div>
          <div class="kpi-sub">${escapeHtml(market.lastWorkoutDate || "No workouts yet")}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Workouts</div>
          <div class="kpi-val num">${escapeHtml(market.workoutCount)}</div>
          <div class="kpi-sub">${escapeHtml(market.firstWorkoutDate || "N/A")} &rarr; ${escapeHtml(market.lastWorkoutDate || "N/A")}</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Active Listings</div>
          <div class="kpi-val num up">${activeCount} / ${tickers.length}</div>
          <div class="kpi-sub">${delistedCount} delisted</div>
        </div>
        <div class="kpi-cell">
          <div class="kpi-label">Weekly Volume</div>
          <div class="kpi-val num">${weeklySets} sets</div>
          <div class="kpi-sub">${escapeHtml(formatTonnage(weeklyTonnage))}</div>
        </div>
      </div>
    </section>`;
  }

  const rows = tickers
    .map((t) => {
      const rowCls =
        !isIpo && t.status === "DELISTED"
          ? ' class="row-delisted"'
          : t.status === "NEVER LISTED"
            ? ' class="row-never"'
            : "";
      const chg1 = safeNum(t.changePct, 0);
      const chg4 = safeNum(t.change4wPct, 0);
      const chg1Cls = t.status === "NEVER LISTED" ? "muted" : chg1 >= 0 ? "up" : "down";
      const chg4Cls = t.status === "NEVER LISTED" ? "muted" : chg4 >= 0 ? "up" : "down";
      const idleCls =
        t.lastTradedDaysAgo === null
          ? "muted"
          : t.lastTradedDaysAgo >= 28
            ? "down"
            : t.lastTradedDaysAgo >= 14
              ? "amber"
              : "muted";

      const indexSub =
        isIpo && t.status === "NEVER LISTED"
          ? "SUBSCRIPTION FAILED — zero allocation. The underwriters are disappointed."
          : t.sector;

      return `<tr${rowCls}>
        <td><a class="sym-link" href="${escapeHtml(tickerHref(t, { isDemo }))}">${escapeHtml(t.symbol)}</a></td>
        <td>${escapeHtml(t.name)}<span class="name-sub">${escapeHtml(indexSub)}</span></td>
        <td class="r num">${formatPrice(t.price)}</td>
        <td class="r num ${chg1Cls}">${t.status === "NEVER LISTED" ? "&mdash;" : formatSigned(chg1, "%")}</td>
        <td class="r num ${chg4Cls}">${t.status === "NEVER LISTED" ? "&mdash;" : formatSigned(chg4, "%")}</td>
        <td class="r num">${safeNum(t.volumeSets, 0)}</td>
        <td class="r num muted">${escapeHtml(formatTonnage(t.tonnageKg))}</td>
        <td class="r num ${idleCls}">${escapeHtml(formatLastTraded(t.lastTradedDaysAgo))}</td>
        <td class="r">${
          isBailoutEligible(t)
            ? `<div class="status-stack">${renderStatusBadge(t.status, { ipo: isIpo })}${renderBailoutForm(t, { isDemo })}</div>`
            : renderStatusBadge(t.status, { ipo: isIpo })
        }</td>
        <td class="r">${renderSparkline(t.sparkline, t.status, chg1)}</td>
      </tr>`;
    })
    .join("\n");

  const body = `
<main class="shell">
  ${renderHeader({ connected, isDemo, activePage: "market" })}
  ${renderModeBanner({
    isDemo,
    isIpo,
    connected,
    generatedAt: market.generatedAt,
    workoutCount: market.workoutCount,
    truncated: market.truncated,
  })}
  ${heroBlock}

  <section class="panel" aria-labelledby="market-watch-title">
    <div class="panel-head">
      <strong id="market-watch-title">Market Watch // Muscle Group Indices</strong>
      <span>Weekly Mon&ndash;Sun UTC &middot; ${safeNum(market.unclassifiedSets, 0)} unclassified sets skipped</span>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Symbol</th>
            <th>Index</th>
            <th class="r">Price</th>
            <th class="r">1W %</th>
            <th class="r">4W %</th>
            <th class="r">Volume (Sets)</th>
            <th class="r">Tonnage</th>
            <th class="r">Last Traded</th>
            <th class="r">Status</th>
            <th class="r">Trend</th>
          </tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>
    </div>
  </section>

  <section class="panel" style="margin-top:14px;" aria-labelledby="wire-title">
    <div class="panel-head">
      <strong id="wire-title">Earnings Wire // Deterministic Alerts</strong>
      <span>${alerts.length + (recap ? 1 : 0)} Active Filing${alerts.length + (recap ? 1 : 0) === 1 ? "" : "s"}</span>
    </div>
    ${renderAlertsList(alerts, { isDemo, recap })}
  </section>

  ${renderFooter()}
</main>`;

  const pageTitle = isIpo
    ? "Liftdaq — IPO DAY"
    : isDemo
      ? "Liftdaq — Personal Muscle Exchange (Demo Feed)"
      : "Liftdaq — Personal Muscle Exchange";

  return renderLayout({
    title: pageTitle,
    tickerBar: renderTickerTape(tickers, { isDemo, ipo: isIpo }),
    body,
  });
}

/**
 * Renders the single-ticker detail page with weekly OHLC candlestick chart.
 */
export function renderTickerDetailPage(ticker, market, options = {}) {
  const isDemo = market.mode === "demo";
  const isIpo = !isDemo && Boolean(market.ipo);
  const connected = Boolean(options.connected);
  const backHref = isDemo ? "/?demo=1" : "/";
  const chg1 = safeNum(ticker.changePct, 0);
  const chg4 = safeNum(ticker.change4wPct, 0);
  const chg1Cls = ticker.status === "NEVER LISTED" ? "muted" : chg1 >= 0 ? "up" : "down";
  const chg4Cls = ticker.status === "NEVER LISTED" ? "muted" : chg4 >= 0 ? "up" : "down";
  const symbolAlerts = Array.isArray(ticker.alerts) && ticker.alerts.length > 0
    ? ticker.alerts
    : (Array.isArray(market.alerts) ? market.alerts.filter((a) => a.symbol === ticker.symbol) : []);

  const extraNote =
    ticker.symbol === "$CHEST" && safeNum(ticker.mondaySharePct, 0) >= 50
      ? ` · Monday share: ${safeNum(ticker.mondaySharePct, 0).toFixed(0)}% of all sets.`
      : "";

  const body = `
<main class="shell">
  ${renderHeader({ connected, isDemo, activePage: "market" })}
  ${renderModeBanner({
    isDemo,
    isIpo,
    connected,
    generatedAt: market.generatedAt,
    workoutCount: market.workoutCount,
    truncated: market.truncated,
  })}

  <a class="back-link" href="${escapeHtml(backHref)}">&larr; Back to Market Watch</a>

  <section class="panel">
    <div class="detail-header">
      <div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
          <h1 style="margin:0;font-size:28px;">${escapeHtml(ticker.symbol)}</h1>
          ${renderStatusBadge(ticker.status, { ipo: isIpo })}
        </div>
        <div style="font-size:14px;color:var(--text);">${escapeHtml(ticker.name)}</div>
        <div style="font-size:11px;color:var(--dim);letter-spacing:0.06em;">${escapeHtml(ticker.sector)}</div>
      </div>
      <div class="detail-price-box">
        <div class="detail-price num">${formatPrice(ticker.price)}</div>
        <div class="detail-chg num">
          <span class="${chg1Cls}">1W ${ticker.status === "NEVER LISTED" ? "N/A" : formatSigned(chg1, "%")}</span>
          <span class="muted"> &middot; </span>
          <span class="${chg4Cls}">4W ${ticker.status === "NEVER LISTED" ? "N/A" : formatSigned(chg4, "%")}</span>
        </div>
        ${isBailoutEligible(ticker) ? `<div style="margin-top:10px;">${renderBailoutForm(ticker, { isDemo, large: true })}</div>` : ""}
      </div>
    </div>

    <div class="chart-wrap">
      ${renderCandlestickChart(ticker.series, ticker.symbol)}
    </div>

    <div class="stats-grid">
      <div class="stat-cell">
        <div class="stat-label">Price (Close)</div>
        <div class="stat-val num">${formatPrice(ticker.price)}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">1W Change</div>
        <div class="stat-val num ${chg1Cls}">${ticker.status === "NEVER LISTED" ? "&mdash;" : formatSigned(chg1, "%")}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">4W Change</div>
        <div class="stat-val num ${chg4Cls}">${ticker.status === "NEVER LISTED" ? "&mdash;" : formatSigned(chg4, "%")}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">All-Time High</div>
        <div class="stat-val ${ticker.allTimeHigh ? "up" : "muted"}">${ticker.allTimeHigh ? "YES" : "NO"}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Total Sets</div>
        <div class="stat-val num">${safeNum(ticker.totalSets, 0)}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Active Weeks</div>
        <div class="stat-val num">${safeNum(ticker.activeWeeks, 0)}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Last Traded</div>
        <div class="stat-val num">${escapeHtml(formatLastTraded(ticker.lastTradedDaysAgo))}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Status</div>
        <div class="stat-val" style="font-size:12px;">${renderStatusBadge(ticker.status, { ipo: isIpo })}</div>
      </div>
    </div>

    <div class="footnote">
      Methodology: Weekly Mon&ndash;Sun UTC buckets. Non-warmup score = tonnage + 100&times;sets + duration/6 + distance/10.
      Baseline = mean score of first 4 active weeks. Close = max(1, 100&times;(0.65&times;trailing 4W avg + 0.35&times;week score)/baseline).
      High/Low = &plusmn;0.4% wick envelope. Flat dashes indicate pre-listing weeks.${escapeHtml(extraNote)}
    </div>
  </section>

  <section class="panel" style="margin-top:14px;">
    <div class="panel-head">
      <strong>${escapeHtml(ticker.symbol)} // Filings &amp; Alerts</strong>
      <span>${symbolAlerts.length} Item${symbolAlerts.length === 1 ? "" : "s"}</span>
    </div>
    ${renderAlertsList(symbolAlerts, {
      isDemo,
      emptyText: `No active filings for ${ticker.symbol}. Unusually normal behavior.`,
    })}
  </section>

  ${renderFooter()}
</main>`;

  return renderLayout({
    title: `${ticker.symbol} — Liftdaq`,
    tickerBar: renderTickerTape(market.tickers || [ticker], { isDemo, ipo: isIpo }),
    body,
  });
}

/**
 * Renders the Liftdaq Privacy Policy page.
 */
export function renderPrivacyPage(options = {}) {
  const connected = Boolean(options.connected);
  const body = `
<main class="shell">
  ${renderHeader({ connected, isDemo: false, activePage: "privacy" })}

  <section class="panel panel-pad">
    <div class="kicker">Compliance &amp; Privacy Disclosure</div>
    <h1>Privacy Policy</h1>
    <p class="muted" style="font-size:11px;margin-bottom:18px;">Last updated: 2026-12-22 &middot; Short version: your workouts are yours, not our inventory.</p>

    <div class="prose">
      <h2>What Liftdaq Accesses</h2>
      <p>
        When you click <strong>Connect Hevy</strong>, Hevy asks you to authorize OAuth access with the scopes
        configured by the Liftdaq integration: <code>read-workout</code>, <code>read-exercise</code>,
        <code>read-body-measurement</code>, and <code>modify-routine</code> (reading your workouts, exercises,
        and body measurements, and modifying routines). Liftdaq reads your <strong>workouts</strong> (dates,
        exercise template IDs, set types, weight, reps, duration, and distance) and shared <strong>exercise
        templates</strong> (ID, title, type, primary muscle group, and custom flag). It creates a new
        non-destructive routine via <code>POST /routines</code> only when you submit a Central Bank Bailout
        form. Existing routines are never edited or deleted, and body measurements are not fetched.
      </p>

      <h2>Who Sees Your Data</h2>
      <p>
        Only you. Live market boards and ticker pages are rendered strictly for the authorizing session cookie.
        There are no public profiles, no leaderboards, and no cross-user statistics.
      </p>

      <h2>Where Data Is Stored</h2>
      <ul>
        <li><strong>Cloudflare KV</strong> stores your OAuth token bundle (including <code>user_id</code>, <code>username</code>, and <code>profile_pic</code> when provided, tied to a random session cookie), short-lived CSRF state nonces (10-minute TTL), a Hevy user-to-session lookup key for signed webhooks (deleted on logout), your latest post-close webhook recap (30-day TTL, deleted on logout), a minimal normalized cache of your recent workouts (up to 300 workouts, 6-hour TTL), and a shared non-personal cache of exercise template metadata (7-day TTL).</li>
        <li>Session cookies are <code>HttpOnly</code>, <code>SameSite=Lax</code>, and <code>Secure</code> over HTTPS.</li>
      </ul>

      <h2>What We Never Do</h2>
      <ul>
        <li>We do not sell, rent, or broker your data.</li>
        <li>We do not run ads or third-party analytics trackers.</li>
        <li>We do not train AI or LLM models on your workouts.</li>
        <li>We do not aggregate cross-user performance statistics.</li>
      </ul>

      <h2>Disconnecting &amp; Deletion</h2>
      <p>
        You can disconnect at any time by visiting <a href="/oauth/logout" style="color:var(--amber);text-decoration:underline;">Logout</a>,
        which clears your session cookie and deletes your stored OAuth token, webhook user mapping, workout cache,
        and post-close recap from Cloudflare KV.
        You should also revoke Liftdaq&rsquo;s access inside your Hevy account settings to invalidate any refresh tokens upstream.
      </p>

      <h2>Contact</h2>
      <p>
        Privacy questions or deletion requests: <a href="mailto:kkkjk31@gmail.com" style="color:var(--amber);text-decoration:underline;">kkkjk31@gmail.com</a>.
      </p>
    </div>
  </section>

  ${renderFooter()}
</main>`;

  return renderLayout({
    title: "Privacy Policy — Liftdaq",
    body,
  });
}

/**
 * Renders a cohesive dark-terminal notice page (used by OAuth handlers & errors).
 */
export function renderNoticePage({
  status = 500,
  code = `${status} // NOTICE`,
  title = "Terminal Notice",
  message = "",
  details = [],
  ctaHref = "/",
  ctaLabel = "Return to Terminal",
}) {
  const detailsHtml =
    details.length > 0
      ? `<ul class="notice-details">${details.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>`
      : "";

  const accentCls = status >= 400 ? "down" : "up";

  const body = `
<main class="center-shell">
  <div class="topbar" style="margin-bottom:16px;">
    <div class="brand">
      <a class="brand-mark" href="/">LIFT<span>DAQ</span></a>
      <span class="brand-sub">System Notice</span>
    </div>
    <span class="badge">${escapeHtml(code)}</span>
  </div>
  <section class="panel panel-pad">
    <div class="kicker ${accentCls}">${escapeHtml(code)}</div>
    <h1 style="font-size:26px;margin-bottom:10px;">${escapeHtml(title)}</h1>
    <p class="hero-copy" style="margin-bottom:12px;">${escapeHtml(message)}</p>
    ${detailsHtml}
    <div class="hero-actions" style="margin-top:20px;">
      <a class="btn" href="${escapeHtml(ctaHref)}">${escapeHtml(ctaLabel)}</a>
      <a class="btn btn-ghost" href="/?demo=1">View Demo Feed</a>
    </div>
  </section>
</main>`;

  return renderLayout({
    title: `${title} — Liftdaq`,
    body,
  });
}

/**
 * Renders the terminal-styled 404 page.
 */
export function renderNotFoundPage(pathname = "/") {
  return renderNoticePage({
    status: 404,
    code: "404 // SYMBOL NOT FOUND",
    title: "Ticker Not Listed",
    message: `No route matched "${pathname}". The requested symbol or endpoint may have been delisted or never filed.`,
    details: [
      "Available routes: /, /ticker/:symbol, /card, /card.svg, /analysis, /privacy, /api/market, /api/demo, /health",
    ],
    ctaHref: "/",
    ctaLabel: "Back to Market Watch",
  });
}

/**
 * Renders the Central Bank Bailout confirmation page (simulated demo or live write).
 */
export function renderBailoutResultPage({
  simulated = false,
  ticker,
  routineTitle,
  routineNotes = "",
  routineId = null,
  exercises = [],
  message = "",
  boardHref = "/",
  tickerHref: backTickerHref = "/",
}) {
  const code = simulated ? "200 // SIMULATED BAILOUT" : "200 // LIQUIDITY INJECTED";
  const badgeCls = simulated ? "badge-amber" : "badge-green";
  const title = simulated
    ? `${ticker.symbol} Bailout (Simulated)`
    : `${ticker.symbol} Bailed Out`;

  const exerciseItems = exercises
    .map((ex) => {
      const noteHtml = ex.note
        ? `<div class="muted" style="width:100%;font-size:11px;">${escapeHtml(ex.note)}</div>`
        : "";
      return `<li><strong>${escapeHtml(ex.title)}</strong><span class="muted">${escapeHtml(ex.prescription)}</span>${noteHtml}</li>`;
    })
    .join("");

  const appNote = simulated
    ? "Demo feed only — zero API calls sent; no routine was created."
    : "Open the Hevy app to find your new routine. Existing routines were not modified.";

  const idRow = routineId
    ? `<div><strong>Routine ID:</strong> <span class="num">${escapeHtml(routineId)}</span></div>`
    : "";

  const body = `
<main class="center-shell">
  <div class="topbar" style="margin-bottom:16px;">
    <div class="brand">
      <a class="brand-mark" href="/">LIFT<span>DAQ</span></a>
      <span class="brand-sub">Central Bank Facility</span>
    </div>
    <span class="badge ${badgeCls}">${escapeHtml(code)}</span>
  </div>
  <section class="panel panel-pad">
    <div class="kicker ${simulated ? "amber" : "up"}">${escapeHtml(code)}</div>
    <h1 style="font-size:26px;margin-bottom:10px;">${escapeHtml(title)}</h1>
    <p class="hero-copy" style="margin-bottom:12px;">${escapeHtml(message)}</p>
    <div class="routine-meta-box">
      <div><strong>${simulated ? "Routine (would be created):" : "Routine Created:"}</strong> ${escapeHtml(routineTitle)}</div>
      ${idRow}
      ${routineNotes ? `<div style="margin-top:4px;"><strong>Memo:</strong> ${escapeHtml(routineNotes)}</div>` : ""}
    </div>
    <ul class="exercise-list">${exerciseItems}</ul>
    <p class="muted" style="font-size:11px;margin:12px 0 0;">${escapeHtml(appNote)}</p>
    <div class="hero-actions" style="margin-top:20px;">
      <a class="btn" href="${escapeHtml(boardHref)}">Back to Market Watch</a>
      <a class="btn btn-ghost" href="${escapeHtml(backTickerHref)}">Inspect ${escapeHtml(ticker.symbol)}</a>
    </div>
  </section>
</main>`;

  return renderLayout({
    title: `${title} — Liftdaq`,
    body,
  });
}

function pickWorstTicker(tickers) {
  if (!Array.isArray(tickers) || tickers.length === 0) return null;
  const delisted = tickers.filter((t) => t.status === "DELISTED");
  if (delisted.length > 0) {
    return [...delisted].sort((a, b) => safeNum(b.lastTradedDaysAgo, 0) - safeNum(a.lastTradedDaysAgo, 0))[0];
  }
  const warning = tickers.filter((t) => t.status === "DELISTING WARNING");
  if (warning.length > 0) {
    return [...warning].sort((a, b) => safeNum(b.lastTradedDaysAgo, 0) - safeNum(a.lastTradedDaysAgo, 0))[0];
  }
  const active = tickers.filter((t) => t.status !== "NEVER LISTED");
  if (active.length > 0) {
    return [...active].sort((a, b) => safeNum(a.changePct, 0) - safeNum(b.changePct, 0))[0];
  }
  return tickers[0];
}

/**
 * Generates the standalone 1200x630 Shareholder Statement SVG (OG-image ratio).
 * All dynamic strings are XML-escaped.
 */
export function renderShareholderCardSvg(market, options = {}) {
  const isDemo = market.mode === "demo";
  const rawUsername = options.username ? String(options.username).trim() : "";
  const username = rawUsername || (isDemo ? "demo_shareholder" : "Hevy Shareholder");
  const dateStr =
    typeof market.generatedAt === "string" && market.generatedAt.length >= 10
      ? market.generatedAt.slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const tickers = Array.isArray(market.tickers) ? market.tickers.slice(0, 8) : [];
  const worst = pickWorstTicker(tickers);

  const mono = `ui-monospace, Menlo, Monaco, Consolas, monospace`;

  const rowSvg = tickers
    .map((t, idx) => {
      const y = 186 + idx * 36;
      const bg = idx % 2 === 1 ? "#0c1219" : "#0a0f14";
      const chg = safeNum(t.changePct, 0);
      const isNever = t.status === "NEVER LISTED";
      const chgColor = isNever ? "#64748b" : chg >= 0 ? "#22c55e" : "#ef4444";
      const chgText = isNever ? "N/A" : formatSigned(chg, "%");

      let statusColor = "#94a3b8";
      let statusBg = "#111923";
      let statusText = t.status || "LISTED";
      if (t.status === "DELISTED") {
        statusColor = "#ef4444";
        statusBg = "#261013";
      } else if (t.status === "DELISTING WARNING") {
        statusColor = "#f59e0b";
        statusBg = "#241b0b";
        statusText = "DELISTING WARNING";
      } else if (t.status === "ALL-TIME HIGH") {
        statusColor = "#22c55e";
        statusBg = "#0c2115";
      } else if (t.status === "NEVER LISTED") {
        statusColor = "#64748b";
        statusBg = "#0d131a";
      }

      const rowBorder = t.status === "DELISTED" ? `<rect x="48" y="${y - 23}" width="1104" height="34" fill="#1d0d11" />` : `<rect x="48" y="${y - 23}" width="1104" height="34" fill="${bg}" />`;

      return `${rowBorder}
    <line x1="48" y1="${y + 11}" x2="1152" y2="${y + 11}" stroke="#17212d" stroke-width="1" />
    <text x="68" y="${y}" fill="#f8fafc" font-family="${mono}" font-size="16" font-weight="700">${escapeHtml(t.symbol)}</text>
    <text x="230" y="${y}" fill="#8b99ac" font-family="${mono}" font-size="14">${escapeHtml(t.name)}</text>
    <text x="690" y="${y}" text-anchor="end" fill="#e6edf5" font-family="${mono}" font-size="16" font-weight="700">${formatPrice(t.price)}</text>
    <text x="840" y="${y}" text-anchor="end" fill="${chgColor}" font-family="${mono}" font-size="15" font-weight="700">${escapeHtml(chgText)}</text>
    <text x="955" y="${y}" text-anchor="end" fill="#8b99ac" font-family="${mono}" font-size="14">${safeNum(t.volumeSets, 0)} sets</text>
    <rect x="984" y="${y - 16}" width="150" height="22" fill="${statusBg}" stroke="${statusColor}" stroke-width="1" />
    <text x="1059" y="${y - 1}" text-anchor="middle" fill="${statusColor}" font-family="${mono}" font-size="11" font-weight="700">${escapeHtml(statusText)}</text>`;
    })
    .join("\n");

  const calloutText = worst
    ? worst.status === "DELISTED"
      ? `DELISTING NOTICE: ${worst.symbol} — ${safeNum(worst.lastTradedDaysAgo, 0)} days idle. Delisted pending signs of life.`
      : worst.status === "DELISTING WARNING"
        ? `DELISTING WARNING: ${worst.symbol} — ${safeNum(worst.lastTradedDaysAgo, 0)} days idle. Liquidity evaporating.`
        : worst.status === "NEVER LISTED"
          ? `UNLISTED NOTICE: ${worst.symbol} — Zero recorded volume. Underwriters declined to price.`
          : `RISK DESK WATCH: ${worst.symbol} (${formatSigned(safeNum(worst.changePct, 0), "%")} 1W) — weakest holding on the tape.`
    : "No holdings indexed.";

  const demoPill = isDemo
    ? `<rect x="1032" y="42" width="120" height="26" fill="#241b0b" stroke="#f59e0b" stroke-width="1" /><text x="1092" y="60" text-anchor="middle" fill="#f59e0b" font-family="${mono}" font-size="12" font-weight="700">DEMO FEED</text>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="Liftdaq Shareholder Statement for ${escapeHtml(username)}">
  <rect width="1200" height="630" fill="#05070a" />
  <rect x="24" y="24" width="1152" height="582" fill="#0a0f14" stroke="#1d2835" stroke-width="2" />
  <rect x="24" y="24" width="1152" height="4" fill="#f59e0b" />

  <text x="48" y="66" fill="#f8fafc" font-family="${mono}" font-size="30" font-weight="800" letter-spacing="4">LIFT<tspan fill="#f59e0b">DAQ</tspan></text>
  <text x="236" y="62" fill="#8b99ac" font-family="${mono}" font-size="13" letter-spacing="2">SHAREHOLDER STATEMENT</text>
  ${demoPill}

  <text x="48" y="102" fill="#e6edf5" font-family="${mono}" font-size="16" font-weight="700">ACCOUNT: <tspan fill="#f59e0b">${escapeHtml(username)}</tspan></text>
  <text x="1152" y="102" text-anchor="end" fill="#8b99ac" font-family="${mono}" font-size="14">STATEMENT DATE: ${escapeHtml(dateStr)} &middot; ${safeNum(market.workoutCount, 0)} WORKOUTS</text>

  <line x1="48" y1="120" x2="1152" y2="120" stroke="#2c3c4f" stroke-width="1" />

  <rect x="48" y="132" width="1104" height="30" fill="#080c11" stroke="#1d2835" stroke-width="1" />
  <text x="68" y="152" fill="#64748b" font-family="${mono}" font-size="11" font-weight="700">SYMBOL</text>
  <text x="230" y="152" fill="#64748b" font-family="${mono}" font-size="11" font-weight="700">INDEX</text>
  <text x="690" y="152" text-anchor="end" fill="#64748b" font-family="${mono}" font-size="11" font-weight="700">PRICE</text>
  <text x="840" y="152" text-anchor="end" fill="#64748b" font-family="${mono}" font-size="11" font-weight="700">1W %</text>
  <text x="955" y="152" text-anchor="end" fill="#64748b" font-family="${mono}" font-size="11" font-weight="700">VOLUME</text>
  <text x="1059" y="152" text-anchor="middle" fill="#64748b" font-family="${mono}" font-size="11" font-weight="700">STATUS</text>

${rowSvg}

  <rect x="48" y="476" width="1104" height="58" fill="#1e0d10" stroke="#ef4444" stroke-width="1.5" />
  <rect x="48" y="476" width="6" height="58" fill="#ef4444" />
  <text x="72" y="510" fill="#fca5a5" font-family="${mono}" font-size="15" font-weight="700">${escapeHtml(calloutText)}</text>

  <line x1="48" y1="556" x2="1152" y2="556" stroke="#1d2835" stroke-width="1" />
  <text x="48" y="582" fill="#64748b" font-family="${mono}" font-size="13">Your calves have been delisted. — liftdaq.weihao-dev.workers.dev</text>
  <text x="1152" y="582" text-anchor="end" fill="#526173" font-family="${mono}" font-size="12">NOT FINANCIAL ADVICE</text>
</svg>`;
}

/**
 * Renders the /card page containing the inline Shareholder Statement SVG,
 * download link, and no-JS copy-link affordance.
 */
export function renderCardPage(market, options = {}) {
  const isDemo = market.mode === "demo";
  const isIpo = !isDemo && Boolean(market.ipo);
  const connected = Boolean(options.connected);
  const username = options.username || (isDemo ? "demo_shareholder" : "Hevy Shareholder");
  const svgPath = isDemo ? "/card.svg?demo=1" : "/card.svg";
  const cardSvgUrl = options.cardSvgUrl || svgPath;
  const inlineSvg = renderShareholderCardSvg(market, { username });

  const body = `
<main class="shell">
  ${renderHeader({ connected, isDemo, activePage: "card" })}
  ${renderModeBanner({
    isDemo,
    isIpo,
    connected,
    generatedAt: market.generatedAt,
    workoutCount: market.workoutCount,
    truncated: market.truncated,
  })}

  <section class="panel">
    <div class="panel-head">
      <strong>Shareholder Statement // OG Card (1200&times;630 SVG)</strong>
      <span>${escapeHtml(username)}</span>
    </div>
    <div class="card-svg-wrap">
      ${inlineSvg}
    </div>
    <div class="panel-pad">
      <div class="hero-actions" style="margin-bottom:14px;">
        <a class="btn" href="${escapeHtml(svgPath)}" download="liftdaq-shareholder-statement.svg">Download SVG</a>
        <a class="btn btn-ghost" href="${escapeHtml(svgPath)}" target="_blank" rel="noopener noreferrer">Open Raw /card.svg</a>
        ${isDemo ? "" : `<a class="btn btn-ghost" href="/card?demo=1">Preview Demo Card</a>`}
      </div>
      <div class="kpi-label" style="margin-bottom:6px;">Direct SVG URL (select and copy; no JavaScript required)</div>
      <div class="copy-row">
        <input class="copy-input" type="text" readonly value="${escapeHtml(cardSvgUrl)}" aria-label="Shareholder card SVG URL" />
        <a class="nav-link" style="border-color:var(--border-bright);" href="${escapeHtml(cardSvgUrl)}">${escapeHtml(svgPath)}</a>
      </div>
    </div>
  </section>

  ${renderFooter()}
</main>`;

  return renderLayout({
    title: isDemo ? "Shareholder Statement (Demo) — Liftdaq" : "Shareholder Statement — Liftdaq",
    tickerBar: renderTickerTape(market.tickers || [], { isDemo, ipo: isIpo }),
    body,
  });
}

/**
 * Generates an inline SVG weight × reps scatter chart with Pareto frontier
 * and iso-e1RM contour curves (Epley: w = e1RM / (1 + r / 30)).
 */
function renderAnalysisScatterSvg(tickerAnalysis) {
  const points = Array.isArray(tickerAnalysis?.points) ? tickerAnalysis.points : [];
  const frontier = Array.isArray(tickerAnalysis?.frontier) ? tickerAnalysis.frontier : [];

  if (points.length === 0) {
    return `<div class="chart-empty">No positive weight &times; reps sets recorded for ${escapeHtml(tickerAnalysis?.symbol || "this ticker")}.</div>`;
  }

  const width = 820;
  const height = 340;
  const padLeft = 64;
  const padRight = 26;
  const padTop = 24;
  const padBottom = 46;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  let minRep = points[0].reps;
  let maxRep = points[0].reps;
  let minW = points[0].weight;
  let maxW = points[0].weight;
  for (const p of points) {
    if (p.reps < minRep) minRep = p.reps;
    if (p.reps > maxRep) maxRep = p.reps;
    if (p.weight < minW) minW = p.weight;
    if (p.weight > maxW) maxW = p.weight;
  }

  const xMin = Math.max(0, Math.floor(minRep - 1));
  const xMax = Math.max(xMin + 4, Math.ceil(maxRep + 1));
  const yPad = Math.max(5, (maxW - minW) * 0.14);
  const yMin = Math.max(0, Math.floor((minW - yPad) / 5) * 5);
  const yMax = Math.max(yMin + 10, Math.ceil((maxW + yPad) / 5) * 5);

  const xOf = (r) => padLeft + ((r - xMin) / (xMax - xMin || 1)) * plotW;
  const yOf = (w) => padTop + plotH - ((w - yMin) / (yMax - yMin || 1)) * plotH;

  // Gridlines Y (5 levels) and X (up to 8 ticks).
  const yGrid = [0, 0.25, 0.5, 0.75, 1]
    .map((ratio) => {
      const val = yMax - ratio * (yMax - yMin);
      const y = (padTop + ratio * plotH).toFixed(1);
      return `<line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="#192330" stroke-width="1" stroke-dasharray="${ratio === 1 ? "" : "3,4"}" /><text x="${padLeft - 8}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-size="10">${Math.round(val)}</text>`;
    })
    .join("");

  const repSpan = xMax - xMin;
  const xStep = Math.max(1, Math.ceil(repSpan / 10));
  const xTicks = [];
  for (let r = xMin; r <= xMax; r += xStep) {
    xTicks.push(r);
  }
  const xGrid = xTicks
    .map((r) => {
      const x = xOf(r).toFixed(1);
      return `<line x1="${x}" y1="${padTop}" x2="${x}" y2="${padTop + plotH}" stroke="#111923" stroke-width="1" /><text x="${x}" y="${padTop + plotH + 16}" text-anchor="middle" fill="#64748b" font-size="10">${r}</text>`;
    })
    .join("");

  // Iso-e1RM contour curves (w = e1rm / (1 + r / 30)) for 2-3 levels.
  const bestE1 = safeNum(tickerAnalysis.bestE1rm, 0);
  const rawLevels = [bestE1 * 0.7, bestE1 * 0.85, bestE1].map((v) => Math.max(5, Math.round(v / 5) * 5));
  const isoLevels = [...new Set(rawLevels)].sort((a, b) => a - b);

  const isoSvg = isoLevels
    .map((level) => {
      const cmds = [];
      let lastIn = null;
      const samples = 40;
      for (let i = 0; i <= samples; i++) {
        const r = xMin + (i / samples) * (xMax - xMin);
        const w = level / (1 + r / 30);
        if (w >= yMin && w <= yMax) {
          const px = xOf(r).toFixed(1);
          const py = yOf(w).toFixed(1);
          cmds.push(`${cmds.length === 0 ? "M" : "L"}${px},${py}`);
          lastIn = { x: Number(px), y: Number(py) };
        }
      }
      if (cmds.length < 2) return "";
      const label = lastIn
        ? `<text x="${Math.min(width - padRight - 4, lastIn.x).toFixed(1)}" y="${Math.max(padTop + 10, lastIn.y - 4).toFixed(1)}" text-anchor="end" fill="#475569" font-size="9">e1RM ${level}kg</text>`
        : "";
      return `<path d="${cmds.join(" ")}" fill="none" stroke="#334155" stroke-width="1" stroke-dasharray="4,4" />${label}`;
    })
    .join("");

  // Pareto frontier polyline (sorted by reps asc).
  const frontierPath =
    frontier.length >= 2
      ? `<polyline fill="none" stroke="#f59e0b" stroke-width="2" stroke-linejoin="round" points="${frontier
          .map((p) => `${xOf(p.reps).toFixed(1)},${yOf(p.weight).toFixed(1)}`)
          .join(" ")}" />`
      : "";

  const bestSet = tickerAnalysis.bestE1rmSet;

  // Data points (non-frontier first so frontier sits on top).
  const ordered = [...points].sort((a, b) => (a.isFrontier ? 1 : 0) - (b.isFrontier ? 1 : 0));
  const dotsSvg = ordered
    .map((p) => {
      const cx = xOf(p.reps).toFixed(1);
      const cy = yOf(p.weight).toFixed(1);
      const radius = Math.min(8, 3.2 + Math.sqrt(Math.max(1, safeNum(p.count, 1))) * 0.9).toFixed(1);
      const fill = p.isFrontier ? "#f59e0b" : "rgba(56,189,248,0.45)";
      const stroke = p.isFrontier ? "#fde68a" : "#38bdf8";
      const sw = p.isFrontier ? "1.5" : "0.7";
      const titleText = `${p.weight} kg × ${p.reps} reps (${p.count} set${p.count === 1 ? "" : "s"}, e1RM ${p.e1rm} kg)${p.isFrontier ? " [FRONTIER]" : ""}`;
      return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"><title>${escapeHtml(titleText)}</title></circle>`;
    })
    .join("");

  const bestLabel = bestSet
    ? `<text x="${Math.min(width - padRight - 4, xOf(bestSet.reps) + 9).toFixed(1)}" y="${Math.max(padTop + 12, yOf(bestSet.weight) - 8).toFixed(1)}" fill="#22c55e" font-size="10" font-weight="700">Peak e1RM ${safeNum(bestSet.e1rm, 0).toFixed(1)} kg</text>`
    : "";

  const axisLabels = `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="#2c3c4f" stroke-width="1" />
    <line x1="${padLeft}" y1="${padTop + plotH}" x2="${width - padRight}" y2="${padTop + plotH}" stroke="#2c3c4f" stroke-width="1" />
    <text x="${(padLeft + plotW / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#8b99ac" font-size="11" letter-spacing="1">REPS</text>
    <text transform="translate(18 ${(padTop + plotH / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" fill="#8b99ac" font-size="11" letter-spacing="1">WEIGHT (KG)</text>`;

  return `<svg class="analysis-svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${escapeHtml(tickerAnalysis.symbol)} weight by reps Pareto frontier">
    ${yGrid}
    ${xGrid}
    ${isoSvg}
    ${frontierPath}
    ${dotsSvg}
    ${bestLabel}
    ${axisLabels}
  </svg>`;
}

/**
 * Renders the Technical Analysis Desk (/analysis) page.
 */
export function renderAnalysisPage(analysis, options = {}) {
  const isDemo = Boolean(options.isDemo);
  const isIpo = !isDemo && Boolean(options.ipo);
  const connected = Boolean(options.connected);
  const tickers = Array.isArray(analysis?.tickers) ? analysis.tickers : [];
  const totalSets = safeNum(analysis?.totalQualifiedSets, 0);

  if (totalSets === 0) {
    const body = `
<main class="shell">
  ${renderHeader({ connected, isDemo, activePage: "analysis" })}
  <section class="panel panel-pad">
    <div class="kicker amber">TECHNICAL ANALYSIS DESK</div>
    <h1>Desk Closed — Insufficient Liquidity</h1>
    <p class="hero-copy">
      The frontier is where your excuses run out. No non-warmup sets with positive weight and reps were found
      in your live account yet. Log weighted sets in Hevy and refresh, or inspect the demo desk.
    </p>
    <div class="hero-actions">
      <a class="btn" href="/analysis?demo=1">Open Demo Desk</a>
      <a class="btn btn-ghost" href="/">Back to Market Watch</a>
    </div>
  </section>
  ${renderFooter()}
</main>`;

    return renderLayout({
      title: "Technical Analysis Desk — Liftdaq",
      body,
    });
  }

  const selected = options.selectedTicker || analysis.topTicker || tickers[0];
  const suffix = isDemo ? "&demo=1" : "";

  const tabsHtml = tickers
    .map((t) => {
      const isAct = selected && t.symbol === selected.symbol;
      const slug = encodeURIComponent(t.slug.toLowerCase());
      return `<a class="ticker-tab${isAct ? " active" : ""}" href="/analysis?ticker=${escapeHtml(slug)}${suffix}">${escapeHtml(t.symbol)} <span class="muted" style="font-weight:400;">(${t.setCount})</span></a>`;
    })
    .join("");

  const summaryRows = tickers
    .map((t) => {
      const slug = encodeURIComponent(t.slug.toLowerCase());
      const activeRow = selected && t.symbol === selected.symbol ? ' style="background:rgba(245,158,11,0.06);"' : "";
      const bestText = t.bestE1rmSet
        ? `${t.bestE1rm.toFixed(1)} kg (${t.bestE1rmSet.weight}×${t.bestE1rmSet.reps})`
        : "—";
      return `<tr${activeRow}>
        <td><a class="sym-link" href="/analysis?ticker=${escapeHtml(slug)}${suffix}">${escapeHtml(t.symbol)}</a></td>
        <td class="r num">${t.setCount}</td>
        <td class="r num">${t.maxWeight > 0 ? `${t.maxWeight} kg` : "—"}</td>
        <td class="r num">${escapeHtml(bestText)}</td>
        <td class="r num">${t.frontierCount}</td>
        <td class="${t.liquidityGap.includes("desert") || t.liquidityGap.includes("gap") ? "amber" : "muted"}">${escapeHtml(t.liquidityGap)}</td>
      </tr>`;
    })
    .join("\n");

  const selectedBestText = selected.bestE1rmSet
    ? `${selected.bestE1rm.toFixed(1)} kg`
    : "—";
  const selectedBestSub = selected.bestE1rmSet
    ? `${selected.bestE1rmSet.weight} kg × ${selected.bestE1rmSet.reps}`
    : "No weighted sets";

  const body = `
<main class="shell">
  ${renderHeader({ connected, isDemo, activePage: "analysis" })}
  ${renderModeBanner({
    isDemo,
    isIpo,
    connected,
    generatedAt: options.generatedAt,
    workoutCount: options.workoutCount || 0,
    truncated: Boolean(options.truncated),
  })}

  <section class="panel panel-pad" style="margin-bottom:14px;">
    <div class="kicker amber">TECHNICAL ANALYSIS DESK</div>
    <h1 style="font-size:28px;margin-bottom:6px;">The frontier is where your excuses run out.</h1>
    <p class="hero-copy" style="margin-bottom:0;">
      Weight &times; reps Pareto frontier across non-warmup sets (${totalSets} qualified).
      Amber line marks non-dominated sets; dashed curves show Epley iso-e1RM contours: w = e1RM / (1 + r / 30).
    </p>
  </section>

  <section class="panel">
    <div class="panel-head">
      <strong>${escapeHtml(selected.symbol)} // Weight &times; Reps Frontier</strong>
      <span>${selected.setCount} sets &middot; ${selected.frontierCount} frontier pt${selected.frontierCount === 1 ? "" : "s"}</span>
    </div>
    <div class="ticker-tabs" role="tablist" aria-label="Select ticker chart">
      ${tabsHtml}
    </div>
    <div class="chart-wrap">
      ${renderAnalysisScatterSvg(selected)}
    </div>
    <div class="stats-grid">
      <div class="stat-cell">
        <div class="stat-label">Qualified Sets</div>
        <div class="stat-val num">${selected.setCount}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Max Weight</div>
        <div class="stat-val num">${selected.maxWeight > 0 ? `${selected.maxWeight} kg` : "—"}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Best Epley e1RM</div>
        <div class="stat-val num up">${escapeHtml(selectedBestText)}</div>
        <div class="kpi-sub">${escapeHtml(selectedBestSub)}</div>
      </div>
      <div class="stat-cell">
        <div class="stat-label">Liquidity Gap</div>
        <div class="stat-val amber" style="font-size:13px;">${escapeHtml(selected.liquidityGap)}</div>
      </div>
    </div>
  </section>

  <section class="panel" style="margin-top:14px;">
    <div class="panel-head">
      <strong>All Holdings // Frontier Summary</strong>
      <span>Click symbol to switch chart</span>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Symbol</th>
            <th class="r">Sets</th>
            <th class="r">Max Weight</th>
            <th class="r">Best e1RM</th>
            <th class="r">Frontier Pts</th>
            <th>Liquidity Gap</th>
          </tr>
        </thead>
        <tbody>
${summaryRows}
        </tbody>
      </table>
    </div>
  </section>

  ${renderFooter()}
</main>`;

  return renderLayout({
    title: `${selected.symbol} Technical Analysis — Liftdaq`,
    body,
  });
}
