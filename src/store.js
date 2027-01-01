// 프로젝트(평면 + 측정 기록)의 모양과 저장. 기록은 이 기기의 브라우저에만 남는다.
import { emptyPlan, newId, roomAt } from './plan.js';

export const STORAGE_KEY = 'wifi-map:v1';
const PLAN_KINDS = new Set(['none', 'rooms', 'image']);

export function emptyProject(kind = 'none') {
  return { version: 1, plan: emptyPlan(kind), points: [], router: null, sample: false };
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** 저장돼 있던 값을 믿지 않고 모양을 다시 맞춘다. 쓸 수 없으면 null. */
export function normalizeProject(raw) {
  if (!raw || typeof raw !== 'object' || !raw.plan || !PLAN_KINDS.has(raw.plan.kind)) return null;
  const kind = raw.plan.kind;
  const plan = emptyPlan(kind);
  if (kind === 'image') {
    if (typeof raw.plan.image !== 'string' || !raw.plan.image.startsWith('data:image/')) return null;
    if (!num(raw.plan.w) || !num(raw.plan.h) || raw.plan.w <= 0 || raw.plan.h <= 0) return null;
    plan.image = raw.plan.image;
    plan.w = raw.plan.w;
    plan.h = raw.plan.h;
  }
  if (kind === 'rooms' && Array.isArray(raw.plan.rooms)) {
    for (const r of raw.plan.rooms) {
      if (!r || !num(r.x) || !num(r.y) || !num(r.w) || !num(r.h) || r.w <= 0 || r.h <= 0) continue;
      plan.rooms.push({
        id: typeof r.id === 'string' ? r.id : newId('room'),
        name: typeof r.name === 'string' ? r.name.slice(0, 20) : '',
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
      });
    }
  }

  const points = [];
  if (Array.isArray(raw.points)) {
    for (const p of raw.points) {
      if (!p || !num(p.down) || p.down <= 0) continue;
      const hasPosition = num(p.x) && num(p.y);
      if (kind !== 'none' && !hasPosition) continue;
      points.push({
        id: typeof p.id === 'string' ? p.id : newId('pt'),
        x: hasPosition ? p.x : null,
        y: hasPosition ? p.y : null,
        label: typeof p.label === 'string' ? p.label.slice(0, 20) : '',
        down: p.down,
        latency: num(p.latency) && p.latency > 0 ? p.latency : null,
        jitter: num(p.jitter) && p.jitter >= 0 ? p.jitter : null,
        at: num(p.at) ? p.at : Date.now(),
        backend: p.backend === 'local' ? 'local' : 'internet',
      });
    }
  }

  const router =
    kind !== 'none' && raw.router && num(raw.router.x) && num(raw.router.y)
      ? { x: raw.router.x, y: raw.router.y }
      : null;

  return { version: 1, plan, points, router, sample: raw.sample === true };
}

function defaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadProject(storage = defaultStorage()) {
  if (!storage) return null;
  try {
    const text = storage.getItem(STORAGE_KEY);
    if (!text) return null;
    return normalizeProject(JSON.parse(text));
  } catch {
    return null;
  }
}

/** @returns {boolean} 저장에 성공했는지. 용량이 모자라거나 저장이 막혀 있으면 false. */
export function saveProject(project, storage = defaultStorage()) {
  if (!storage) return false;
  try {
    if (!project || project.sample) {
      storage.removeItem(STORAGE_KEY);
      return true;
    }
    storage.setItem(STORAGE_KEY, JSON.stringify(project));
    return true;
  } catch {
    return false;
  }
}

export function clearProject(storage = defaultStorage()) {
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // 저장이 막혀 있으면 지울 것도 없다.
  }
}

/** 새 측정점의 기본 이름. 방 안이면 방 이름을 쓰고, 같은 이름이 있으면 번호를 붙인다. */
export function defaultLabel(project, x, y) {
  if (project.plan.kind !== 'rooms') return '';
  const room = roomAt(project.plan, x, y);
  if (!room || !room.name) return '';
  const used = new Set(project.points.map((p) => p.label));
  if (!used.has(room.name)) return room.name;
  let n = 2;
  while (used.has(`${room.name} ${n}`)) n += 1;
  return `${room.name} ${n}`;
}

/** 측정 대상이 섞여 있는지(인터넷 서버와 집 안 서버). 섞이면 서로 비교할 수 없다. */
export function hasMixedBackends(project) {
  const kinds = new Set(project.points.map((p) => p.backend));
  return kinds.size > 1;
}

/** 어떤 화면인지 미리 볼 수 있는 예시. 실제 측정값이 아니다. */
export function sampleProject() {
  const project = emptyProject('rooms');
  project.sample = true;
  project.plan.rooms = [
    { id: 'sample-living', name: '거실', x: 1, y: 1, w: 6, h: 5 },
    { id: 'sample-kitchen', name: '주방', x: 7, y: 1, w: 4, h: 3 },
    { id: 'sample-bath', name: '화장실', x: 7, y: 4, w: 4, h: 2 },
    { id: 'sample-main', name: '안방', x: 1, y: 6, w: 5, h: 5 },
    { id: 'sample-room2', name: '방 2', x: 6, y: 6, w: 5, h: 5 },
  ];
  project.router = { x: 2, y: 4.6 };
  const at = Date.UTC(2026, 0, 1, 3, 0, 0);
  const add = (id, label, x, y, down, latency, jitter) =>
    project.points.push({ id, x, y, label, down, latency, jitter, at, backend: 'internet' });
  add('sample-1', '거실', 3, 3, 182, 9, 1.2);
  add('sample-2', '거실 소파', 6, 5, 141, 10, 1.6);
  add('sample-3', '주방', 9, 2.5, 96, 11, 2.1);
  add('sample-4', '화장실', 9.5, 5, 41, 14, 3.4);
  add('sample-5', '안방', 3, 8.5, 74, 12, 2.2);
  add('sample-6', '방 2', 8, 8, 19, 21, 6.5);
  add('sample-7', '방 2 창가', 10, 10, 7.5, 34, 11);
  return project;
}
