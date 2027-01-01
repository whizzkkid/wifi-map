// 측정점에서 평면 전체의 추정값 격자를 만든다.
import { fitGP } from './gp.js';
import { planView, roomAt, pointInRoom } from './plan.js';

export const MIN_POINTS_FOR_MAP = 3;
// 잰 곳에서 이만큼(평면 대각선에 대한 비율) 넘게 떨어진 자리가 남아 있으면 그곳을 더 재 보라고 권한다.
const HINT_GAP_RATIO = 0.22;
const HINT_GRID = 40;
const IMAGE_HINT_INSET = 0.1; // 사진 가장자리는 대개 여백이라 권하지 않는다
const ROOM_HINT_MARGIN = 0.75; // 벽에 붙은 자리는 권하지 않는다(미터)

/** 지도에 쓸 수 있는 측정점만 고른다. */
export function mappablePoints(project, metricKey) {
  return project.points.filter(
    (p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p[metricKey]) && p[metricKey] > 0,
  );
}

/**
 * 다음에 재면 좋을 자리. 보여 주는 값(속도, 지연)과 상관없이 위치만으로 정한다.
 *  1) 아직 한 번도 재지 않은 방이 있으면 그 방 한가운데(잰 곳에서 가장 먼 방부터)
 *  2) 없으면 잰 곳에서 가장 먼 자리. 충분히 멀 때만 권한다.
 * @returns {null | {x:number, y:number, distance:number, reason:'room'|'gap', room?:string}}
 */
export function computeHint(project, view) {
  const plan = project.plan;
  if (plan.kind === 'none') return null;
  const points = project.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!points.length) return null;
  const nearest = (x, y) => {
    let best = Infinity;
    for (const p of points) best = Math.min(best, Math.hypot(p.x - x, p.y - y));
    return best;
  };

  if (plan.kind === 'rooms') {
    let pick = null;
    for (const room of plan.rooms) {
      if (points.some((p) => pointInRoom(room, p.x, p.y))) continue;
      const cx = room.x + room.w / 2;
      const cy = room.y + room.h / 2;
      if (roomAt(plan, cx, cy) !== room) continue; // 다른 방에 덮인 자리
      const distance = nearest(cx, cy);
      if (!pick || distance > pick.distance) pick = { x: cx, y: cy, distance, reason: 'room', room: room.name };
    }
    if (pick) return pick;
  }

  const candidate = (x, y) => {
    if (plan.kind === 'image') {
      return (
        x >= plan.w * IMAGE_HINT_INSET && x <= plan.w * (1 - IMAGE_HINT_INSET) &&
        y >= plan.h * IMAGE_HINT_INSET && y <= plan.h * (1 - IMAGE_HINT_INSET)
      );
    }
    const room = roomAt(plan, x, y);
    if (!room) return false;
    const margin = Math.min(ROOM_HINT_MARGIN, 0.25 * Math.min(room.w, room.h));
    return x >= room.x + margin && x <= room.x + room.w - margin && y >= room.y + margin && y <= room.y + room.h - margin;
  };
  const step = Math.max(view.w, view.h) / HINT_GRID;
  let best = null;
  for (let y = view.y + step / 2; y < view.y + view.h; y += step) {
    for (let x = view.x + step / 2; x < view.x + view.w; x += step) {
      if (!candidate(x, y)) continue;
      const distance = nearest(x, y);
      if (!best || distance > best.distance) best = { x, y, distance, reason: 'gap' };
    }
  }
  return best && best.distance >= HINT_GAP_RATIO * Math.hypot(view.w, view.h) ? best : null;
}

/**
 * @returns {null | {
 *   view:{x:number,y:number,w:number,h:number}, gw:number, gh:number, cell:number,
 *   mean:Float32Array, unc:Float32Array, inside:Uint8Array,
 *   hint:ReturnType<typeof computeHint>, count:number, ready:boolean
 * }}
 * mean은 원래 단위(Mbps, ms)의 추정값, unc는 0(확실)~1(모름).
 * ready는 색 지도를 그릴 만큼 측정점이 모였는지.
 */
export function computeField(project, metricKey, { maxCells = 72 } = {}) {
  const plan = project.plan;
  if (plan.kind === 'none') return null;
  const points = mappablePoints(project, metricKey);
  if (!points.length) return null;

  const view = planView(plan, { extra: [...project.points, project.router] });
  const cell = Math.max(view.w, view.h) / maxCells;
  const gw = Math.max(2, Math.ceil(view.w / cell));
  const gh = Math.max(2, Math.ceil(view.h / cell));
  const diag = Math.hypot(view.w, view.h);

  const gp = fitGP(
    points.map((p) => ({ x: p.x, y: p.y, v: Math.log10(p[metricKey]) })),
    { diag },
  );
  if (!gp) return null;

  const mean = new Float32Array(gw * gh);
  const unc = new Float32Array(gw * gh);
  const inside = new Uint8Array(gw * gh);
  // 잰 값 사이를 메우다 보면 어떤 측정값보다도 크거나 작은 값이 나올 수 있다.
  // 재지 않은 곳을 실제로 잰 어느 곳보다 빠르다거나 느리다고 말하지 않도록 잰 값의 범위 안으로 묶는다.
  let lowest = Infinity;
  let highest = -Infinity;
  for (const p of points) {
    lowest = Math.min(lowest, p[metricKey]);
    highest = Math.max(highest, p[metricKey]);
  }

  for (let j = 0; j < gh; j++) {
    const y = view.y + (j + 0.5) * cell;
    for (let i = 0; i < gw; i++) {
      const x = view.x + (i + 0.5) * cell;
      const idx = j * gw + i;
      const prediction = gp.predict(x, y);
      mean[idx] = Math.min(highest, Math.max(lowest, Math.pow(10, prediction.mean)));
      unc[idx] = prediction.uncertainty;
      const isInside =
        plan.kind === 'rooms' ? roomAt(plan, x, y) !== null : x >= 0 && x <= plan.w && y >= 0 && y <= plan.h;
      inside[idx] = isInside ? 1 : 0;
    }
  }

  return {
    view, gw, gh, cell, mean, unc, inside,
    hint: computeHint(project, view),
    count: points.length,
    ready: points.length >= MIN_POINTS_FOR_MAP,
  };
}

/** 격자에서 한 지점의 추정값을 읽는다(가장 가까운 칸). */
export function sampleField(field, x, y) {
  const i = Math.min(field.gw - 1, Math.max(0, Math.floor((x - field.view.x) / field.cell)));
  const j = Math.min(field.gh - 1, Math.max(0, Math.floor((y - field.view.y) / field.cell)));
  const idx = j * field.gw + i;
  return { mean: field.mean[idx], uncertainty: field.unc[idx], inside: field.inside[idx] === 1 };
}
