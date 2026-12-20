import type {
  CivitaiAdvisorBarChartData,
  CivitaiAdvisorChartSpec,
  CivitaiAdvisorLineChartData,
} from '../../../shared/civitaiAdvisorChartTypes.ts';

const SVG_W = 600;
const SVG_H = 320;
const EXPORT_SCALE = 2; // 1200x640 crisp HiDPI PNG for articles & downloads
const DEFAULT_COLORS = ['#818cf8', '#34d399', '#fbbf24', '#f472b6', '#38bdf8', '#a78bfa'];

export function fmtAdvisorChartVal(val: number): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(2).replace(/\.?0+$/, '')}K`;
  return Number.isInteger(n) ? n.toLocaleString() : n.toFixed(1);
}

function escapeXml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeColor(color: string | undefined, fallbackIdx = 0): string {
  if (color && /^#[0-9a-fA-F]{3,8}$/.test(color.trim())) return color.trim();
  return DEFAULT_COLORS[fallbackIdx % DEFAULT_COLORS.length];
}

function truncateLabel(text: string, maxChars: number): string {
  const clean = String(text || '').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function buildLineSvgBody(data: CivitaiAdvisorLineChartData): string {
  const padL = 56;
  const padR = 24;
  const padT = 76;
  const padB = 42;
  const plotW = SVG_W - padL - padR;
  const plotH = SVG_H - padT - padB;

  const allVals = data.series.flatMap((s) => s.values.filter((v) => Number.isFinite(v)));
  const rawMin = allVals.length > 0 ? Math.min(...allVals) : 0;
  const rawMax = allVals.length > 0 ? Math.max(...allVals) : 1;
  const minVal = rawMin === rawMax ? Math.max(0, rawMin - 1) : rawMin;
  const maxVal = rawMin === rawMax ? rawMax + 1 : rawMax;
  const range = Math.max(1e-6, maxVal - minVal);
  const count = Math.max(1, data.labels.length);

  const xFor = (i: number) =>
    count <= 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW;
  const yFor = (v: number) => padT + plotH - ((v - minVal) / range) * plotH;

  const parts: string[] = [];

  // Horizontal gridlines & Y ticks
  for (let t = 0; t <= 3; t++) {
    const frac = t / 3;
    const y = padT + plotH - frac * plotH;
    const tickVal = minVal + frac * range;
    parts.push(
      `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${SVG_W - padR}" y2="${y.toFixed(1)}" stroke="#27272a" stroke-dasharray="3 3" stroke-width="1" />`,
      `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="#71717a" font-size="10" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(fmtAdvisorChartVal(tickVal))}</text>`
    );
  }

  // Series area fills + lines + point markers
  data.series.forEach((s, sIdx) => {
    const color = safeColor(s.color, sIdx);
    const pts = s.values.map((v, i) => ({ x: xFor(i), y: yFor(v) }));
    if (pts.length === 0) return;

    const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    if (data.series.length === 1 && pts.length > 1) {
      const baseY = (padT + plotH).toFixed(1);
      const areaD = `M ${pts[0].x.toFixed(1)},${baseY} L ${pts
        .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
        .join(' L ')} L ${pts[pts.length - 1].x.toFixed(1)},${baseY} Z`;
      parts.push(`<path d="${areaD}" fill="${color}" fill-opacity="0.14" />`);
    }
    if (pts.length > 1) {
      parts.push(
        `<polyline fill="none" stroke="${color}" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round" points="${poly}" />`
      );
    }
    if (pts.length <= 24) {
      for (const p of pts) {
        parts.push(
          `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.75" fill="${color}" stroke="#09090b" stroke-width="1" />`
        );
      }
    }
  });

  // X-axis labels (up to 5 evenly spaced)
  const labelIndices =
    count <= 5
      ? Array.from({ length: count }, (_, i) => i)
      : [0, Math.round((count - 1) * 0.25), Math.round((count - 1) * 0.5), Math.round((count - 1) * 0.75), count - 1];
  for (const idx of Array.from(new Set(labelIndices))) {
    const anchor = idx === 0 ? 'start' : idx === count - 1 ? 'end' : 'middle';
    parts.push(
      `<text x="${xFor(idx).toFixed(1)}" y="${SVG_H - 16}" text-anchor="${anchor}" fill="#a1a1aa" font-size="10" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(truncateLabel(data.labels[idx] || '', 12))}</text>`
    );
  }

  // Legend row if multiple series
  if (data.series.length > 1) {
    let lx = padL;
    const ly = 64;
    data.series.forEach((s, idx) => {
      const color = safeColor(s.color, idx);
      const label = truncateLabel(s.label, 18);
      parts.push(
        `<rect x="${lx}" y="${ly - 7}" width="8" height="8" rx="2" fill="${color}" />`,
        `<text x="${lx + 12}" y="${ly}" fill="#d4d4d8" font-size="10" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(label)}</text>`
      );
      lx += 24 + label.length * 6;
    });
  }

  return parts.join('\n');
}

function buildBarSvgBody(data: CivitaiAdvisorBarChartData): string {
  const items = data.items.slice(0, 8);
  const labelColW = 175;
  const padL = 20;
  const padR = 64;
  const padT = 68;
  const padB = 22;
  const barAreaX = padL + labelColW;
  const barAreaW = SVG_W - barAreaX - padR;
  const availH = SVG_H - padT - padB;
  const rowH = Math.min(30, availH / Math.max(1, items.length));
  const barH = Math.max(12, rowH - 10);
  const maxVal = Math.max(1e-6, ...items.map((i) => Math.max(0, Number(i.value) || 0)));

  const parts: string[] = [];
  items.forEach((item, idx) => {
    const y = padT + idx * rowH;
    const val = Math.max(0, Number(item.value) || 0);
    const w = Math.max(4, (val / maxVal) * barAreaW);
    const color = safeColor(item.color, idx);
    const textY = y + barH / 2 + 3.5;

    parts.push(
      `<text x="${barAreaX - 10}" y="${textY.toFixed(1)}" text-anchor="end" fill="#e4e4e7" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(truncateLabel(item.label, 24))}</text>`,
      `<rect x="${barAreaX}" y="${y.toFixed(1)}" width="${barAreaW}" height="${barH.toFixed(1)}" rx="4" fill="#18181b" />`,
      `<rect x="${barAreaX}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${barH.toFixed(1)}" rx="4" fill="${color}" fill-opacity="0.88" />`,
      `<text x="${(barAreaX + w + 8).toFixed(1)}" y="${textY.toFixed(1)}" text-anchor="start" fill="#d4d4d8" font-size="10.5" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">${escapeXml(fmtAdvisorChartVal(val))}${data.unit ? ` ${escapeXml(data.unit)}` : ''}</text>`
    );
  });

  return parts.join('\n');
}

/**
 * Generates a self-contained dark-mode SVG document for PNG rasterization and download.
 * All dynamic strings are strictly XML-escaped.
 */
export function buildAdvisorChartSvgMarkup(chart: CivitaiAdvisorChartSpec): string {
  const body =
    chart.data.layout === 'line'
      ? buildLineSvgBody(chart.data)
      : buildBarSvgBody(chart.data);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_W}" height="${SVG_H}" viewBox="0 0 ${SVG_W} ${SVG_H}">`,
    `<rect x="0.5" y="0.5" width="${SVG_W - 1}" height="${SVG_H - 1}" rx="12" fill="#09090b" stroke="#27272a" stroke-width="1" />`,
    `<text x="20" y="28" fill="#f4f4f5" font-size="14" font-weight="600" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(truncateLabel(chart.title, 62))}</text>`,
    chart.subtitle
      ? `<text x="20" y="46" fill="#a1a1aa" font-size="11" font-family="ui-sans-serif, system-ui, sans-serif">${escapeXml(truncateLabel(chart.subtitle, 82))}</text>`
      : '',
    body,
    `</svg>`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Rasterizes an Advisor chart spec into a 2x HiDPI PNG data URL in the browser.
 */
export async function renderAdvisorChartToPngBase64(
  chart: CivitaiAdvisorChartSpec
): Promise<string> {
  const svgMarkup = buildAdvisorChartSvgMarkup(chart);
  const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to render chart SVG to image.'));
      el.src = blobUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = SVG_W * EXPORT_SCALE;
    canvas.height = SVG_H * EXPORT_SCALE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');
    ctx.scale(EXPORT_SCALE, EXPORT_SCALE);
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, SVG_W, SVG_H);
    ctx.drawImage(img, 0, 0, SVG_W, SVG_H);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Triggers a browser PNG download for an inline Advisor chart.
 */
export async function downloadAdvisorChartPng(chart: CivitaiAdvisorChartSpec): Promise<void> {
  const dataUrl = await renderAdvisorChartToPngBase64(chart);
  const slug = chart.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = `${slug || 'advisor-chart'}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Replaces `[CHART:<id>]` placeholders in article HTML with uploaded Civitai CDN `<img>` tags,
 * appends any remaining uploaded charts (e.g. newly generated charts) cleanly, and strips
 * leftover unresolved placeholders. Only allows `https://` image URLs.
 */
export function embedUploadedChartsIntoArticleHtml(
  contentHtml: string,
  uploadedCharts: ReadonlyArray<{ chart: CivitaiAdvisorChartSpec; url: string }>
): string {
  let html = String(contentHtml || '');
  const appendedBlocks: string[] = [];

  for (const { chart, url } of uploadedCharts) {
    const trimmedUrl = String(url || '').trim();
    if (!/^https:\/\//i.test(trimmedUrl)) continue;
    const alt = escapeXml(chart.title || 'Analytics chart');
    const safeUrl = escapeXml(trimmedUrl);
    const imgBlock = `<p><img src="${safeUrl}" alt="${alt}" /></p>`;

    const escapedId = chart.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockRe = new RegExp(`<p>\\s*\\[CHART:${escapedId}\\]\\s*</p>`, 'gi');
    const inlineRe = new RegExp(`\\[CHART:${escapedId}\\]`, 'gi');

    if (blockRe.test(html)) {
      html = html.replace(blockRe, imgBlock);
    } else if (inlineRe.test(html)) {
      html = html.replace(inlineRe, `</p>${imgBlock}<p>`);
    } else {
      appendedBlocks.push(imgBlock);
    }
  }

  // Strip any leftover unreplaced [CHART:...] markers so raw placeholders never enter the editor
  html = html.replace(/<p>\s*\[CHART:[^\]]+\]\s*<\/p>/gi, '');
  html = html.replace(/\[CHART:[^\]]+\]/gi, '');
  html = html.replace(/<p>\s*<\/p>/gi, '');

  if (appendedBlocks.length > 0) {
    html = [html.trim(), ...appendedBlocks].filter(Boolean).join('\n');
  }
  return html.trim();
}
