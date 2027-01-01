// 결과를 한 장의 이미지로 만든다. 밝은 바탕으로 고정해 어디에 붙여도 읽히게 한다.
import { METRICS, scaleRgb, rgbCss, tickPosition, formatValue } from './colors.js';
import { drawMap, mapAspect, wrapText, roundRect, FONT, THEMES } from './render.js';

const W = 540; // 논리 너비. 실제 이미지는 두 배 크기로 그린다.
const PAD = 24;
const SCALE = 2;
const MAX_ROWS = 12;
const BAR_COLOR = '#2370cd';

/** 왼쪽은 기준선에 붙고 오른쪽 끝만 둥근 막대. */
function barPath(ctx, x, y, w, h) {
  const r = Math.min(4, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x, y + h);
  ctx.closePath();
}

function measureLines(ctx, font, text, width) {
  ctx.font = font;
  return wrapText(ctx, text, width);
}

/**
 * @param {object} o
 *   project, view, field, heat(밝은 화면용 색 이미지), image, metric, names(Map),
 *   text({headline, detail, advice}), dateText, createCanvas
 */
export function buildShareCanvas(o) {
  const { project, metric, names, text } = o;
  const theme = THEMES.light;
  const inner = W - PAD * 2;
  const hasMap = project.plan.kind !== 'none';
  const measured = project.points.filter((p) => Number.isFinite(p.down));
  const rows = measured.slice(0, MAX_ROWS);
  const hiddenRows = measured.length - rows.length;

  const probe = o.createCanvas(1, 1).getContext('2d');
  const headlineFont = `700 20px ${FONT}`;
  const bodyFont = `500 14px ${FONT}`;
  const headline = measureLines(probe, headlineFont, text.headline, inner);
  const detail = text.detail ? measureLines(probe, bodyFont, text.detail, inner) : [];
  const mapH = hasMap ? Math.round(inner * mapAspect(o.view)) : 0;

  let height = PAD + 24 + 18; // 제목 줄
  height += headline.length * 28 + detail.length * 21 + 14;
  if (hasMap) height += mapH + 12 + 46;
  height += 14 + rows.length * 30 + (hiddenRows > 0 ? 22 : 0);
  height += 18 + 34 + PAD;

  const canvas = o.createCanvas(W * SCALE, Math.round(height * SCALE));
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, height);

  let y = PAD;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = theme.ink;
  ctx.font = `700 16px ${FONT}`;
  ctx.fillText('와이파이 지도', PAD, y);
  ctx.textAlign = 'right';
  ctx.fillStyle = theme.muted;
  ctx.font = `500 13px ${FONT}`;
  ctx.fillText(o.dateText, W - PAD, y + 2);
  ctx.textAlign = 'left';
  y += 24 + 18;

  ctx.fillStyle = theme.ink;
  ctx.font = headlineFont;
  for (const line of headline) {
    ctx.fillText(line, PAD, y);
    y += 28;
  }
  ctx.fillStyle = theme.muted;
  ctx.font = bodyFont;
  for (const line of detail) {
    ctx.fillText(line, PAD, y);
    y += 21;
  }
  y += 14;

  if (hasMap) {
    ctx.save();
    ctx.translate(PAD, y);
    drawMap(ctx, {
      project,
      view: o.view,
      field: o.field,
      heat: o.heat,
      image: o.image,
      metric,
      mode: 'light',
      width: inner,
      height: mapH,
      names,
      selectedId: null,
      pending: null,
      showHint: false,
    });
    ctx.restore();
    ctx.strokeStyle = '#deded9';
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD + 0.5, y + 0.5, inner - 1, mapH - 1);
    y += mapH + 12;

    // 범례
    const m = METRICS[metric];
    const gradient = ctx.createLinearGradient(PAD, 0, PAD + inner, 0);
    for (let i = 0; i <= 16; i++) gradient.addColorStop(i / 16, rgbCss(scaleRgb(i / 16, 'light')));
    ctx.fillStyle = gradient;
    roundRect(ctx, PAD, y, inner, 10, 5);
    ctx.fill();
    ctx.fillStyle = theme.muted;
    ctx.font = `500 11px ${FONT}`;
    ctx.textBaseline = 'top';
    const ticks = [...m.ticks].sort((a, b) => tickPosition(metric, a) - tickPosition(metric, b));
    ticks.forEach((tick, i) => {
      const x = PAD + (inner * tickPosition(metric, tick)) / 100;
      ctx.textAlign = i === 0 ? 'left' : i === ticks.length - 1 ? 'right' : 'center';
      ctx.fillText(String(tick), x, y + 14);
    });
    ctx.font = `600 11px ${FONT}`;
    ctx.fillStyle = theme.ink;
    ctx.textAlign = 'left';
    ctx.fillText(m.badWord, PAD, y + 30);
    ctx.textAlign = 'right';
    ctx.fillText(m.goodWord, PAD + inner, y + 30);
    ctx.textAlign = 'center';
    ctx.fillStyle = theme.muted;
    ctx.font = `500 11px ${FONT}`;
    ctx.fillText(`${m.label} (${m.unit})`, PAD + inner / 2, y + 30);
    ctx.textAlign = 'left';
    y += 46;
  }

  // 측정 기록: 이름, 막대, 속도
  y += 14;
  const maxDown = Math.max(...rows.map((p) => p.down), 1);
  const nameW = 120;
  const valueW = 86;
  const barW = inner - nameW - valueW - 16;
  ctx.textBaseline = 'middle';
  for (const p of rows) {
    const cy = y + 15;
    ctx.fillStyle = theme.ink;
    ctx.font = `600 14px ${FONT}`;
    ctx.textAlign = 'left';
    let name = names.get(p.id) ?? '';
    while (name.length > 1 && ctx.measureText(name).width > nameW - 8) name = name.slice(0, -1);
    if (name !== (names.get(p.id) ?? '')) name = `${name.slice(0, -1)}…`;
    ctx.fillText(name, PAD, cy);
    ctx.fillStyle = BAR_COLOR;
    barPath(ctx, PAD + nameW, cy - 4, Math.max(3, (barW * p.down) / maxDown), 8);
    ctx.fill();
    ctx.fillStyle = theme.ink;
    ctx.font = `700 14px ${FONT}`;
    ctx.textAlign = 'right';
    ctx.fillText(`${formatValue('down', p.down)} Mbps`, W - PAD, cy);
    y += 30;
  }
  if (hiddenRows > 0) {
    ctx.fillStyle = theme.muted;
    ctx.font = `500 12px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(`그 밖에 ${hiddenRows}곳`, PAD, y + 10);
    y += 22;
  }

  y += 18;
  ctx.strokeStyle = '#deded9';
  ctx.beginPath();
  ctx.moveTo(PAD, y + 0.5);
  ctx.lineTo(W - PAD, y + 0.5);
  ctx.stroke();
  ctx.fillStyle = theme.muted;
  ctx.font = `500 12px ${FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const note = project.sample
    ? '예시 데이터입니다. 실제로 잰 값이 아닙니다.'
    : '폰 브라우저에서 내려받기 속도를 잰 값입니다. 잴 때마다 조금씩 달라집니다.';
  ctx.fillText(note, PAD, y + 12);

  return canvas;
}

export function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('이미지를 만들지 못했습니다.'))), 'image/png');
  });
}

export function shareFileName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `wifi-map-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}.png`;
}
