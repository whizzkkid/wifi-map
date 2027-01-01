// 캔버스에 평면, 색 지도, 측정점을 그린다. 화면용과 저장용 이미지가 같은 함수를 쓴다.
import { EDIT_AREA, roomSizeText, handlePositions } from './plan.js';
import { valueRgb, rgbCss, formatValue } from './colors.js';

export const FONT = 'system-ui, -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif';

export const THEMES = {
  light: {
    surface: '#ffffff',
    room: '#f1f1ed',
    roomLine: '#a9a9a3',
    grid: '#ebebe6',
    ink: '#191919',
    muted: '#666666',
    pill: 'rgba(255, 255, 255, 0.94)',
    pillLine: 'rgba(25, 25, 25, 0.18)',
  },
  dark: {
    surface: '#191919',
    room: '#262626',
    roomLine: '#6a6a6a',
    grid: '#242424',
    ink: '#efefef',
    muted: '#9c9c9c',
    pill: 'rgba(25, 25, 25, 0.92)',
    pillLine: 'rgba(239, 239, 239, 0.28)',
  },
};

const LABEL_ALL_LIMIT = 12;
const POINT_RADIUS = 9;

/** 크기 조절 손잡이를 모서리에서 얼마나 안쪽에 둘지(화면 픽셀). 작은 방에서는 덜 들인다. */
export function handleInsetPx(room, scale) {
  return Math.min(11, 0.25 * Math.min(room.w, room.h) * scale);
}

/** 손잡이를 잡았다고 볼 거리(화면 픽셀). 작은 방에서는 가운데를 끌어 옮길 자리를 남긴다. */
export function handleTolerancePx(room, scale) {
  return Math.min(20, Math.max(9, 0.3 * Math.min(room.w, room.h) * scale));
}

/** 평면 좌표와 화면 좌표 사이의 변환. 비율을 지키며 가운데에 맞춘다. */
export function fitTransform(view, width, height, pad = 14) {
  const scale = Math.max(0.0001, Math.min((width - 2 * pad) / view.w, (height - 2 * pad) / view.h));
  const ox = (width - view.w * scale) / 2 - view.x * scale;
  const oy = (height - view.h * scale) / 2 - view.y * scale;
  return {
    scale,
    ox,
    oy,
    toScreen: (x, y) => [x * scale + ox, y * scale + oy],
    toPlan: (px, py) => [(px - ox) / scale, (py - oy) / scale],
  };
}

/** 지도 영역의 세로/가로 비율. 너무 납작하거나 길쭉해지지 않게 한다. */
export function mapAspect(view) {
  return Math.min(1.3, Math.max(0.6, view.h / view.w));
}

/** 추정값 격자를 색 이미지로 만든다. 잰 곳에서 멀수록 투명해진다. */
export function buildHeatCanvas(field, metricKey, mode, createCanvas) {
  const canvas = createCanvas(field.gw, field.gh);
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(field.gw, field.gh);
  const data = image.data;
  for (let i = 0; i < field.mean.length; i++) {
    const [r, g, b] = valueRgb(metricKey, field.mean[i], mode);
    const alpha = Math.min(1, Math.max(0, (0.97 - field.unc[i]) / 0.45));
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = Math.round(alpha * 255);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

export function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function pill(ctx, theme, text, cx, cy, { bold = true, size = 12, invert = false } = {}) {
  ctx.font = `${bold ? 700 : 500} ${size}px ${FONT}`;
  const w = Math.ceil(ctx.measureText(text).width) + 12;
  const h = size + 8;
  roundRect(ctx, cx - w / 2, cy - h / 2, w, h, h / 2);
  ctx.fillStyle = invert ? theme.ink : theme.pill;
  ctx.fill();
  if (!invert) {
    ctx.strokeStyle = theme.pillLine;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = invert ? theme.surface : theme.ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy + 0.5);
  return { w, h };
}

function clampLabelX(cx, halfWidth, width) {
  return Math.min(width - halfWidth - 3, Math.max(halfWidth + 3, cx));
}

function drawRouter(ctx, theme, x, y, width) {
  // 짙은 동그라미 안에 와이파이 표시
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 14, 0, Math.PI * 2);
  ctx.fillStyle = theme.surface;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 12, 0, Math.PI * 2);
  ctx.fillStyle = theme.ink;
  ctx.fill();
  ctx.strokeStyle = theme.surface;
  ctx.fillStyle = theme.surface;
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  const cy = y + 5.5;
  for (const r of [5, 9]) {
    ctx.beginPath();
    ctx.arc(x, cy, r, Math.PI * 1.27, Math.PI * 1.73);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(x, cy, 1.7, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `600 11px ${FONT}`;
  const half = ctx.measureText('공유기').width / 2 + 6;
  pill(ctx, theme, '공유기', clampLabelX(x, half, width), y + 25, { size: 11, bold: false });
  ctx.restore();
}

function roomsPath(ctx, rooms, t) {
  ctx.beginPath();
  for (const r of rooms) {
    const [x, y] = t.toScreen(r.x, r.y);
    ctx.rect(x, y, r.w * t.scale, r.h * t.scale);
  }
}

function drawRoomName(ctx, theme, room, t, { centered = false, withSize = false } = {}) {
  const [x, y] = t.toScreen(room.x, room.y);
  const w = room.w * t.scale;
  const h = room.h * t.scale;
  if (!room.name && !withSize) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 2, y + 2, w - 4, h - 4);
  ctx.clip();
  ctx.fillStyle = theme.muted;
  if (centered) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 13px ${FONT}`;
    ctx.fillStyle = theme.ink;
    ctx.fillText(room.name, x + w / 2, y + h / 2 - (withSize ? 8 : 0));
    if (withSize) {
      ctx.font = `500 11px ${FONT}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(roomSizeText(room), x + w / 2, y + h / 2 + 9);
    }
  } else {
    // 색 지도 위에서도 읽히도록 바탕색 테두리를 두른다
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `700 11px ${FONT}`;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = theme.surface;
    ctx.globalAlpha = 0.8;
    ctx.strokeText(room.name, x + 7, y + 7);
    ctx.globalAlpha = 1;
    ctx.fillStyle = theme.ink;
    ctx.fillText(room.name, x + 7, y + 7);
  }
  ctx.restore();
}

/**
 * 측정 지도를 (0,0)-(width,height) 영역에 그린다. 호출하는 쪽에서 좌표 변환을 맞춰 둔다.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} o
 */
export function drawMap(ctx, o) {
  const { project, view, width, height, metric, names } = o;
  const theme = THEMES[o.mode] ?? THEMES.light;
  const plan = project.plan;
  const t = fitTransform(view, width, height, o.pad ?? 14);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = o.background ?? theme.surface;
  ctx.fillRect(0, 0, width, height);

  // 1. 평면 바탕
  if (plan.kind === 'image') {
    const [x, y] = t.toScreen(0, 0);
    if (o.image) {
      ctx.drawImage(o.image, x, y, plan.w * t.scale, plan.h * t.scale);
    } else {
      ctx.fillStyle = theme.room;
      ctx.fillRect(x, y, plan.w * t.scale, plan.h * t.scale);
    }
  } else {
    ctx.fillStyle = theme.room;
    roomsPath(ctx, plan.rooms, t);
    ctx.fill();
  }

  // 2. 색 지도
  const field = o.field;
  if (field && field.ready && o.heat) {
    ctx.save();
    if (plan.kind === 'image') {
      const [x, y] = t.toScreen(0, 0);
      ctx.beginPath();
      ctx.rect(x, y, plan.w * t.scale, plan.h * t.scale);
    } else {
      roomsPath(ctx, plan.rooms, t);
    }
    ctx.clip();
    ctx.globalAlpha = plan.kind === 'image' ? 0.66 : 1;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    const [hx, hy] = t.toScreen(field.view.x, field.view.y);
    ctx.drawImage(o.heat, hx, hy, field.gw * field.cell * t.scale, field.gh * field.cell * t.scale);
    ctx.restore();
  }

  // 3. 방 테두리와 이름
  if (plan.kind === 'rooms') {
    ctx.strokeStyle = theme.roomLine;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    for (const room of plan.rooms) {
      const [x, y] = t.toScreen(room.x, room.y);
      ctx.strokeRect(x, y, room.w * t.scale, room.h * t.scale);
    }
    for (const room of plan.rooms) drawRoomName(ctx, theme, room, t);
  }

  // 4. 공유기
  if (project.router) {
    const [x, y] = t.toScreen(project.router.x, project.router.y);
    drawRouter(ctx, theme, x, y, width);
  }

  // 5. 다음에 잴 곳
  if (o.showHint && field && field.hint) {
    const [x, y] = t.toScreen(field.hint.x, field.hint.y);
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 2;
    ctx.strokeStyle = theme.surface;
    ctx.beginPath();
    ctx.arc(x, y, 14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = theme.ink;
    ctx.lineDashOffset = 4;
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - 5, y);
    ctx.lineTo(x + 5, y);
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x, y + 5);
    ctx.stroke();
    ctx.font = `500 11px ${FONT}`;
    const half = ctx.measureText('다음엔 여기').width / 2 + 6;
    const below = y + 28 < height - 6;
    pill(ctx, theme, '다음엔 여기', clampLabelX(x, half, width), below ? y + 27 : y - 27, { size: 11, bold: false });
  }

  // 6. 측정점
  const points = project.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const labelAll = points.length <= LABEL_ALL_LIMIT;
  // 점이 많으면 가장 큰 값과 가장 작은 값, 고른 점에만 숫자를 붙인다.
  let highest = null;
  let lowest = null;
  for (const p of points) {
    if (!Number.isFinite(p[metric])) continue;
    if (!highest || p[metric] > highest[metric]) highest = p;
    if (!lowest || p[metric] < lowest[metric]) lowest = p;
  }
  const ordered = [...points].sort((a, b) => (a.id === o.selectedId) - (b.id === o.selectedId));
  for (const p of ordered) {
    const [x, y] = t.toScreen(p.x, p.y);
    const value = p[metric];
    const selected = p.id === o.selectedId;
    if (selected) {
      ctx.beginPath();
      ctx.arc(x, y, POINT_RADIUS + 6, 0, Math.PI * 2);
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = theme.ink;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(x, y, POINT_RADIUS + 2, 0, Math.PI * 2);
    ctx.fillStyle = theme.surface;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, POINT_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = Number.isFinite(value) ? rgbCss(valueRgb(metric, value, o.colorMode ?? o.mode)) : theme.muted;
    ctx.fill();
    ctx.strokeStyle = theme.ink;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.globalAlpha = 1;

    if (labelAll || selected || p === highest || p === lowest) {
      const text = formatValue(metric, value);
      ctx.font = `700 12px ${FONT}`;
      const half = ctx.measureText(text).width / 2 + 6;
      const above = y - POINT_RADIUS - 24 > 2;
      const offset = POINT_RADIUS + (selected ? 19 : 14);
      pill(ctx, theme, text, clampLabelX(x, half, width), above ? y - offset : y + offset);
    }
  }

  // 7. 지금 고른 위치
  if (o.pending) {
    const [x, y] = t.toScreen(o.pending.x, o.pending.y);
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.strokeStyle = theme.surface;
    ctx.lineWidth = 7;
    ctx.stroke();
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fillStyle = theme.ink;
    ctx.fill();
    ctx.font = `700 12px ${FONT}`;
    const label = o.pendingLabel || '여기';
    const half = ctx.measureText(label).width / 2 + 6;
    const above = y - 36 > 2;
    pill(ctx, theme, label, clampLabelX(x, half, width), above ? y - 28 : y + 28, { invert: true });
  }

  // 8. 예시 표시는 그림 안에 넣어 저장한 이미지에도 남게 한다
  if (project.sample) {
    ctx.font = `700 11px ${FONT}`;
    const w = ctx.measureText('예시 데이터').width + 14;
    pill(ctx, theme, '예시 데이터', width - w / 2 - 8, 17, { size: 11, invert: true });
  }

  ctx.restore();
  return { transform: t, names };
}

/** 방 그리기 화면. */
export function drawEditor(ctx, o) {
  const { plan, width, height } = o;
  const theme = THEMES[o.mode] ?? THEMES.light;
  const view = { x: 0, y: 0, w: EDIT_AREA.w, h: EDIT_AREA.h };
  const t = fitTransform(view, width, height, 0);

  ctx.fillStyle = theme.surface;
  ctx.fillRect(0, 0, width, height);

  // 1 m 모눈
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0; x <= EDIT_AREA.w; x++) {
    const px = Math.round(t.toScreen(x, 0)[0]) + 0.5;
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
  }
  for (let y = 0; y <= EDIT_AREA.h; y++) {
    const py = Math.round(t.toScreen(0, y)[1]) + 0.5;
    ctx.moveTo(0, py);
    ctx.lineTo(width, py);
  }
  ctx.stroke();

  if (!plan.rooms.length && !o.ghost) {
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `600 15px ${FONT}`;
    ctx.fillText('여기를 끌어서 첫 방을 그리세요', width / 2, height / 2 - 10);
    ctx.font = `500 12px ${FONT}`;
    ctx.fillText('모눈 한 칸은 1 m입니다', width / 2, height / 2 + 14);
  }

  for (const room of plan.rooms) {
    const selected = room.id === o.selectedRoomId;
    const [x, y] = t.toScreen(room.x, room.y);
    const w = room.w * t.scale;
    const h = room.h * t.scale;
    ctx.fillStyle = theme.room;
    ctx.globalAlpha = 0.92;
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = selected ? theme.ink : theme.roomLine;
    ctx.lineWidth = selected ? 2.5 : 1.5;
    ctx.strokeRect(x, y, w, h);
    drawRoomName(ctx, theme, room, t, { centered: true, withSize: selected });
  }

  // 이미 잰 곳과 공유기를 흐리게 보여 주어 평면을 고칠 때 기준으로 삼게 한다
  for (const p of o.points ?? []) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const [x, y] = t.toScreen(p.x, p.y);
    ctx.beginPath();
    ctx.arc(x, y, 5, 0, Math.PI * 2);
    ctx.fillStyle = theme.muted;
    ctx.fill();
    ctx.strokeStyle = theme.surface;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  if (o.ghost) {
    const [x, y] = t.toScreen(o.ghost.x, o.ghost.y);
    ctx.save();
    ctx.setLineDash([6, 5]);
    ctx.strokeStyle = theme.ink;
    ctx.lineWidth = 2;
    ctx.strokeRect(x, y, o.ghost.w * t.scale, o.ghost.h * t.scale);
    ctx.restore();
    if (o.ghost.w >= 1 && o.ghost.h >= 1) {
      ctx.fillStyle = theme.ink;
      ctx.font = `600 12px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(roomSizeText(o.ghost), x + (o.ghost.w * t.scale) / 2, y + (o.ghost.h * t.scale) / 2);
    }
  }

  const selectedRoom = plan.rooms.find((r) => r.id === o.selectedRoomId);
  if (selectedRoom) {
    const inset = handleInsetPx(selectedRoom, t.scale) / t.scale;
    for (const [cx, cy] of handlePositions(selectedRoom, inset)) {
      const [x, y] = t.toScreen(cx, cy);
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = theme.ink;
      ctx.fill();
      ctx.strokeStyle = theme.surface;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }
  return t;
}

/** 캔버스 글자를 너비에 맞춰 여러 줄로 나눈다. 띄어쓰기 단위로 끊고, 긴 낱말은 글자 단위로 끊는다. */
export function wrapText(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    let piece = '';
    for (const ch of word) {
      if (ctx.measureText(piece + ch).width > maxWidth && piece) {
        lines.push(piece);
        piece = ch;
      } else {
        piece += ch;
      }
    }
    line = piece;
  }
  if (line) lines.push(line);
  return lines;
}
