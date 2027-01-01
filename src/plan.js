// 평면 모델. 평면은 세 종류다.
//  - 'image': 올린 평면도 사진. 좌표는 가로 100 기준의 임의 단위.
//  - 'rooms': 직접 그린 사각형 방. 좌표는 미터.
//  - 'none' : 평면 없이 방 이름만으로 비교.

export const EDIT_AREA = { w: 12, h: 14 }; // 직접 그리기 작업 영역(미터). 폰 세로 화면에 맞춘 비율
export const GRID = 0.5;
export const MIN_ROOM = 1;
const VIEW_MARGIN = 0.6;
const ROOM_NAMES = ['거실', '안방', '방 2', '방 3', '주방', '화장실', '현관', '베란다'];

let idCounter = 0;
export function newId(prefix = 'id') {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function snap(v, grid = GRID) {
  return Math.round(v / grid) * grid;
}

export function emptyPlan(kind = 'none') {
  if (kind === 'rooms') return { kind, w: EDIT_AREA.w, h: EDIT_AREA.h, rooms: [], image: null };
  return { kind, w: 100, h: 100, rooms: [], image: null };
}

export function imagePlan(dataUrl, naturalWidth, naturalHeight) {
  const ratio = naturalHeight > 0 && naturalWidth > 0 ? naturalHeight / naturalWidth : 1;
  return { kind: 'image', w: 100, h: 100 * ratio, rooms: [], image: dataUrl };
}

/** 방이 작업 영역을 벗어나지 않고 최소 크기를 지키도록 다듬는다. */
export function clampRoom(room, area = EDIT_AREA) {
  const w = Math.min(area.w, Math.max(MIN_ROOM, snap(room.w)));
  const h = Math.min(area.h, Math.max(MIN_ROOM, snap(room.h)));
  const x = Math.min(area.w - w, Math.max(0, snap(room.x)));
  const y = Math.min(area.h - h, Math.max(0, snap(room.y)));
  return { ...room, x, y, w, h };
}

export function pointInRoom(room, x, y) {
  return x >= room.x && x <= room.x + room.w && y >= room.y && y <= room.y + room.h;
}

/** 해당 좌표의 방. 겹치면 나중에 그린 방이 위에 있다. */
export function roomAt(plan, x, y) {
  for (let i = plan.rooms.length - 1; i >= 0; i--) {
    if (pointInRoom(plan.rooms[i], x, y)) return plan.rooms[i];
  }
  return null;
}

/**
 * 고른 방의 모서리 손잡이. 손잡이는 모서리에서 inset만큼 안쪽에 있고, 방 안쪽을 눌렀을 때만 잡힌다.
 * 방 바깥에서 시작한 끌기는 옆방 그리기로 남겨 두기 위해서다. tol과 inset은 평면 단위 거리.
 * @returns {null | {name:'nw'|'ne'|'sw'|'se', cornerX:number, cornerY:number}}
 */
export function handleAt(room, x, y, tol, inset = 0) {
  if (!pointInRoom(room, x, y)) return null;
  const right = room.x + room.w;
  const bottom = room.y + room.h;
  const corners = {
    nw: [room.x, room.y, 1, 1],
    ne: [right, room.y, -1, 1],
    sw: [room.x, bottom, 1, -1],
    se: [right, bottom, -1, -1],
  };
  let best = null;
  let bestDist = tol;
  for (const [name, [cx, cy, sx, sy]] of Object.entries(corners)) {
    const d = Math.hypot(x - (cx + sx * inset), y - (cy + sy * inset));
    if (d <= bestDist) {
      best = { name, cornerX: cx, cornerY: cy };
      bestDist = d;
    }
  }
  return best;
}

/** 손잡이를 그릴 위치(평면 좌표). */
export function handlePositions(room, inset = 0) {
  const right = room.x + room.w;
  const bottom = room.y + room.h;
  return [
    [room.x + inset, room.y + inset],
    [right - inset, room.y + inset],
    [room.x + inset, bottom - inset],
    [right - inset, bottom - inset],
  ];
}

/** 손잡이를 (x, y)로 끌었을 때의 새 사각형. 반대쪽 모서리는 고정된다. */
export function resizeRoom(room, handle, x, y, area = EDIT_AREA) {
  let left = room.x;
  let top = room.y;
  let right = room.x + room.w;
  let bottom = room.y + room.h;
  const px = Math.min(area.w, Math.max(0, snap(x)));
  const py = Math.min(area.h, Math.max(0, snap(y)));
  if (handle.includes('w')) left = Math.min(px, right - MIN_ROOM);
  if (handle.includes('e')) right = Math.max(px, left + MIN_ROOM);
  if (handle.includes('n')) top = Math.min(py, bottom - MIN_ROOM);
  if (handle.includes('s')) bottom = Math.max(py, top + MIN_ROOM);
  return { ...room, x: left, y: top, w: right - left, h: bottom - top };
}

export function nextRoomName(rooms) {
  const used = new Set(rooms.map((r) => r.name));
  for (const name of ROOM_NAMES) if (!used.has(name)) return name;
  let n = rooms.length + 1;
  while (used.has(`방 ${n}`)) n += 1;
  return `방 ${n}`;
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** 새 방을 빈자리에 놓는다. 빈자리가 없으면 왼쪽 위에 겹쳐 놓는다. */
export function addRoom(plan, size = { w: 4, h: 3 }, area = EDIT_AREA) {
  const room = { id: newId('room'), name: nextRoomName(plan.rooms), x: 1, y: 1, w: size.w, h: size.h };
  for (let y = 1; y + size.h <= area.h; y += 1) {
    for (let x = 1; x + size.w <= area.w; x += 1) {
      const candidate = { ...room, x, y };
      if (!plan.rooms.some((r) => overlaps(candidate, r))) {
        plan.rooms.push(candidate);
        return candidate;
      }
    }
  }
  plan.rooms.push(room);
  return room;
}

export function roomsBounds(rooms) {
  if (!rooms.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rooms) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w);
    y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * 화면에 보여 줄 평면 범위.
 * 그리는 중에는 작업 영역 전체, 보는 중에는 방과 측정점을 감싸는 범위.
 */
export function planView(plan, { editing = false, extra = [] } = {}) {
  if (plan.kind === 'image') return { x: 0, y: 0, w: plan.w, h: plan.h };
  if (plan.kind !== 'rooms' || editing) return { x: 0, y: 0, w: EDIT_AREA.w, h: EDIT_AREA.h };
  const bounds = roomsBounds(plan.rooms);
  if (!bounds) return { x: 0, y: 0, w: EDIT_AREA.w, h: EDIT_AREA.h };
  let x0 = bounds.x;
  let y0 = bounds.y;
  let x1 = bounds.x + bounds.w;
  let y1 = bounds.y + bounds.h;
  for (const p of extra) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x: x0 - VIEW_MARGIN, y: y0 - VIEW_MARGIN, w: x1 - x0 + 2 * VIEW_MARGIN, h: y1 - y0 + 2 * VIEW_MARGIN };
}

/** 측정 위치로 쓸 수 있는 곳인지. */
export function insidePlan(plan, x, y) {
  if (plan.kind === 'image') return x >= 0 && x <= plan.w && y >= 0 && y <= plan.h;
  if (plan.kind === 'rooms') return roomAt(plan, x, y) !== null;
  return false;
}

/** 직접 그린 방 크기를 사람이 읽는 글로. */
export function roomSizeText(room) {
  const fmt = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  return `${fmt(room.w)} × ${fmt(room.h)} m`;
}
