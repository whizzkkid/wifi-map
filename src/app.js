// 화면 조작. 상태를 바꾸고 render()로 다시 그리는 단순한 구조다.
import { METRICS, legendGradient, tickPosition, formatValue, formatWithUnit } from './colors.js';
import {
  EDIT_AREA, MIN_ROOM, snap, clampRoom, roomAt, handleAt, resizeRoom, addRoom, nextRoomName,
  newId, planView, insidePlan, imagePlan, roomSizeText,
} from './plan.js';
import { computeField, sampleField } from './field.js';
import { summarize, describe, pointName } from './summary.js';
import { detectBackend, runMeasurement, MeasureError, DEFAULT_LIMITS } from './measure.js';
import {
  emptyProject, loadProject, saveProject, clearProject, defaultLabel, hasMixedBackends, sampleProject,
} from './store.js';
import { drawMap, drawEditor, buildHeatCanvas, mapAspect, handleInsetPx, handleTolerancePx, THEMES } from './render.js';
import { buildShareCanvas, canvasToBlob, shareFileName } from './share.js';

const $ = (id) => document.getElementById(id);
const ROOM_CHIPS = ['거실', '안방', '작은방', '주방', '화장실', '현관', '베란다', '서재'];
const POINT_HIT_PX = 20;
const TOAST_MS = 6000;

const state = {
  project: null,
  screen: 'start',
  metric: 'down',
  mode: 'measure', // 'measure' | 'router'
  pending: null, // 지도에서 고른, 아직 재지 않은 위치
  selectedId: null,
  run: null,
  error: null,
  editor: { selectedRoomId: null, drag: null, ghost: null },
  saveFailed: false,
  backend: null,
  confirmReset: false,
};

let planImage = null; // 올린 평면도 사진
let planImageSrc = null;
let fieldCache = null; // { field, heat, key }
let mapTransform = null;
let mapSize = { width: 0, height: 0 };
let editorTransform = null;
let lastPanelKey = '';
let toastTimer = null;
let toastAction = null;

const themeQuery = window.matchMedia('(prefers-color-scheme: dark)');
const themeMode = () => (themeQuery.matches ? 'dark' : 'light');
// 사진은 대개 흰 바탕이므로, 사진 위에 칠하는 색과 표시는 밝은 화면용을 쓴다.
const colorMode = () => (state.project?.plan.kind === 'image' ? 'light' : themeMode());
const createCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ───────── 상태 보조 ─────────

function persist() {
  const p = state.project;
  if (!p) return;
  state.saveFailed = !saveProject(p) && !p.sample;
}

function invalidateField() {
  fieldCache = null;
}

function pointNames() {
  const names = new Map();
  state.project.points.forEach((p, i) => names.set(p.id, pointName(p, i)));
  return names;
}

function selectedPoint() {
  return state.project?.points.find((p) => p.id === state.selectedId) ?? null;
}

function currentView() {
  const p = state.project;
  return planView(p.plan, { extra: [...p.points, p.router] });
}

function currentField() {
  const p = state.project;
  if (p.plan.kind === 'none') return null;
  const key = `${state.metric}|${colorMode()}`;
  if (fieldCache && fieldCache.key === key) return fieldCache;
  const field = computeField(p, state.metric);
  const heat = field && field.ready ? buildHeatCanvas(field, state.metric, colorMode(), createCanvas) : null;
  fieldCache = { field, heat, key };
  return fieldCache;
}

function ensurePlanImage() {
  const src = state.project?.plan.image ?? null;
  if (src === planImageSrc) return;
  planImageSrc = src;
  planImage = null;
  if (!src) return;
  const img = new Image();
  img.onload = () => {
    if (planImageSrc !== src) return;
    planImage = img;
    render();
  };
  img.src = src;
}

function isCellular() {
  return navigator.connection?.type === 'cellular';
}

// ───────── 캔버스 크기 ─────────

function sizeCanvas(canvas, cssWidth, cssHeight) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.round(cssWidth * dpr);
  const h = Math.round(cssHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  canvas.style.height = `${cssHeight}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

// ───────── 그리기: 지도 화면 ─────────

function renderSummary() {
  const p = state.project;
  const s = summarize(p.points);
  const text = describe(s, { names: pointNames(), hasRouter: !!p.router, hasPlan: p.plan.kind !== 'none' });
  $('summary-headline').textContent = text.headline;
  $('summary-detail').textContent = text.detail;
  $('summary-advice').textContent = text.advice;
  $('summary-advice').hidden = !text.advice;
  return text;
}

function renderLegend() {
  const m = METRICS[state.metric];
  $('legend-bar').style.background = legendGradient(colorMode());
  const ticks = [...m.ticks].sort((a, b) => tickPosition(state.metric, a) - tickPosition(state.metric, b));
  const holder = $('legend-ticks');
  holder.replaceChildren(
    ...ticks.map((tick) => {
      const span = document.createElement('span');
      span.textContent = String(tick);
      span.style.left = `${tickPosition(state.metric, tick)}%`;
      return span;
    }),
  );
  $('legend-bad').textContent = m.badWord;
  $('legend-good').textContent = m.goodWord;
  $('legend-unit').textContent = `${m.label} (${m.unit})`;
}

function mapHintText(cache) {
  const p = state.project;
  if (p.sample) return '점을 누르면 그곳의 값을 볼 수 있습니다.';
  if (state.mode === 'router') return '공유기가 있는 곳을 지도에서 누르세요.';
  if (state.run) return '';
  const count = p.points.length;
  if (count === 0) return '재려는 곳에 서서, 지도에서 그 위치를 누르세요.';
  if (count < 3) return `세 곳 이상 재면 색 지도가 그려집니다. 지금 ${count}곳을 쟀습니다.`;
  const hint = cache?.field?.hint;
  if (hint?.reason === 'room') return '점선 동그라미는 아직 재지 않은 방입니다.';
  if (hint) return '점선 동그라미는 잰 곳에서 가장 먼 자리입니다.';
  return '다른 곳도 누르면 더 잴 수 있습니다.';
}

function renderMapCard() {
  const p = state.project;
  const hasPlan = p.plan.kind !== 'none';
  $('map-card').hidden = !hasPlan;
  if (!hasPlan) return;

  for (const button of $('metric-toggle').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.metric === state.metric));
  }
  $('btn-router').hidden = p.sample;
  $('btn-router').textContent = state.mode === 'router' ? '취소' : p.router ? '공유기 옮기기' : '공유기 표시';
  $('btn-router').setAttribute('aria-pressed', String(state.mode === 'router'));
  $('btn-edit-plan').hidden = p.plan.kind !== 'rooms' || p.sample;

  ensurePlanImage();
  const wrap = $('map-wrap');
  const width = wrap.clientWidth;
  if (!width) return;
  const view = currentView();
  const height = Math.round(width * mapAspect(view));
  const ctx = sizeCanvas($('map-canvas'), width, height);
  const cache = currentField();
  mapSize = { width, height };
  const drawn = drawMap(ctx, {
    project: p,
    view,
    field: cache.field,
    heat: cache.heat,
    image: planImage,
    metric: state.metric,
    mode: colorMode(),
    background: THEMES[themeMode()].surface,
    width,
    height,
    names: pointNames(),
    selectedId: state.selectedId,
    pending: state.pending,
    pendingLabel: state.run ? '재는 중' : '',
    showHint: !state.pending && !state.run && state.mode === 'measure',
  });
  mapTransform = drawn.transform;

  $('map-hint').textContent = mapHintText(cache);
  $('legend').hidden = !(cache.field && cache.field.ready);
  if (!$('legend').hidden) renderLegend();
}

function panelKind() {
  const p = state.project;
  if (state.run) return 'run';
  if (state.error) return 'error';
  if (state.pending) return 'pending';
  if (selectedPoint()) return 'selected';
  if (p.plan.kind === 'none' && !p.sample) return 'add';
  return null;
}

function formatTime(at) {
  try {
    return new Date(at).toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function renderPanel() {
  const kind = panelKind();
  $('panel').hidden = !kind;
  for (const name of ['add', 'pending', 'run', 'error', 'selected']) {
    $(`panel-${name}`).hidden = kind !== name;
  }
  const point = selectedPoint();
  const key = `${kind}|${state.pending ? `${state.pending.x},${state.pending.y}` : ''}|${point?.id ?? ''}|${point?.at ?? ''}`;
  const changed = key !== lastPanelKey;
  lastPanelKey = key;

  for (const el of document.querySelectorAll('.cellular-note')) el.hidden = !isCellular();

  if (kind === 'pending' && changed) {
    $('pending-label').value = defaultLabel(state.project, state.pending.x, state.pending.y);
  }
  if (kind === 'run') {
    updateRunDisplay();
  }
  if (kind === 'error') {
    $('error-message').textContent = state.error.message;
    $('btn-error-retry').hidden = !state.error.target;
  }
  if (kind === 'selected') {
    if (changed) $('selected-label').value = point.label;
    $('selected-label').placeholder = pointNames().get(point.id) ?? '이름';
    $('selected-label').readOnly = state.project.sample;
    $('selected-down').textContent = formatWithUnit('down', point.down);
    $('selected-latency').textContent = Number.isFinite(point.latency) ? formatWithUnit('latency', point.latency) : '–';
    $('selected-jitter').textContent = Number.isFinite(point.jitter) ? `${point.jitter.toFixed(1)} ms` : '–';
    $('selected-time').textContent = state.project.sample ? '예시' : formatTime(point.at);
    $('btn-selected-delete').hidden = state.project.sample;
    $('btn-selected-remeasure').hidden = state.project.sample;
  }
}

function updateRunDisplay() {
  const run = state.run;
  if (!run) return;
  $('run-phase').textContent = run.phase === 'latency' ? '지연 시간 재는 중' : '속도 재는 중';
  $('run-value').textContent = Number.isFinite(run.mbps) ? formatValue('down', run.mbps) : '–';
  const percent = Math.round((run.phase === 'latency' ? run.progress * 0.2 : 0.2 + run.progress * 0.8) * 100);
  $('run-progress-fill').style.width = `${percent}%`;
  $('run-progress').setAttribute('aria-valuenow', String(percent));
}

function renderResults() {
  const p = state.project;
  const measured = p.points;
  $('results').hidden = measured.length === 0;
  if (!measured.length) return;
  const names = pointNames();
  const s = summarize(measured);
  const maxDown = Math.max(...measured.map((pt) => pt.down));
  $('results-count').textContent = `${measured.length}곳`;

  const rows = measured.map((pt) => {
    const tr = document.createElement('tr');
    tr.dataset.id = pt.id;
    tr.setAttribute('aria-selected', String(pt.id === state.selectedId));

    const main = document.createElement('td');
    const box = document.createElement('div');
    box.className = 'row-main';
    const nameLine = document.createElement('div');
    nameLine.className = 'row-name';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = names.get(pt.id);
    nameLine.append(button);
    if (s.count >= 2 && s.fastest !== s.slowest) {
      const tagText = pt === s.fastest ? '가장 빠름' : pt === s.slowest ? '가장 느림' : '';
      if (tagText) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = tagText;
        nameLine.append(tag);
      }
    }
    const bar = document.createElement('div');
    bar.className = 'row-bar';
    bar.style.width = `${Math.max(1, (pt.down / maxDown) * 100)}%`;
    box.append(nameLine, bar);
    main.append(box);

    const cell = (metric, value) => {
      const td = document.createElement('td');
      td.className = 'num';
      const strong = document.createElement('strong');
      strong.textContent = Number.isFinite(value) ? formatValue(metric, value) : '–';
      const unit = document.createElement('span');
      unit.className = 'unit';
      unit.textContent = METRICS[metric].unit;
      td.append(strong, unit);
      return td;
    };
    tr.append(main, cell('down', pt.down), cell('latency', pt.latency));
    return tr;
  });
  $('results-body').replaceChildren(...rows);
}

function renderMapScreen() {
  const p = state.project;
  $('sample-banner').hidden = !p.sample;
  renderSummary();
  renderMapCard();
  renderPanel();
  renderResults();
  $('mixed-warning').hidden = !hasMixedBackends(p);
  $('save-warning').hidden = !state.saveFailed;
  $('btn-reset').hidden = state.confirmReset || p.sample;
  $('reset-confirm').hidden = !state.confirmReset;
}

// ───────── 그리기: 방 그리기 화면 ─────────

function selectedRoom() {
  return state.project?.plan.rooms.find((r) => r.id === state.editor.selectedRoomId) ?? null;
}

function renderEditor() {
  const p = state.project;
  const wrap = $('editor-wrap');
  const width = wrap.clientWidth;
  if (width) {
    const height = Math.round((width * EDIT_AREA.h) / EDIT_AREA.w);
    const ctx = sizeCanvas($('editor-canvas'), width, height);
    editorTransform = drawEditor(ctx, {
      plan: p.plan,
      width,
      height,
      mode: themeMode(),
      selectedRoomId: state.editor.selectedRoomId,
      ghost: state.editor.ghost,
      points: p.points,
    });
  }
  const room = selectedRoom();
  $('room-panel').hidden = !room;
  if (room) {
    if (document.activeElement !== $('room-name')) $('room-name').value = room.name;
    $('room-size').textContent = `크기 ${roomSizeText(room)}`;
    for (const chip of $('room-chips').children) {
      chip.setAttribute('aria-pressed', String(chip.textContent === room.name));
    }
  }
  const count = p.plan.rooms.length;
  $('editor-count').textContent = count ? `방 ${count}개` : '';
  $('btn-editor-done').disabled = count === 0;
  $('btn-editor-back').hidden = count > 0 || p.points.length > 0;
}

function render() {
  const screen = state.project ? state.screen : 'start';
  $('screen-start').hidden = screen !== 'start';
  $('screen-editor').hidden = screen !== 'editor';
  $('screen-map').hidden = screen !== 'map';
  if (screen === 'editor') renderEditor();
  if (screen === 'map') renderMapScreen();
}

// ───────── 알림 ─────────

function showToast(text, actionLabel, action) {
  clearTimeout(toastTimer);
  $('toast-text').textContent = text;
  $('toast-action').hidden = !actionLabel;
  $('toast-action').textContent = actionLabel ?? '';
  toastAction = action ?? null;
  $('toast').hidden = false;
  toastTimer = setTimeout(hideToast, TOAST_MS);
}

function hideToast() {
  clearTimeout(toastTimer);
  $('toast').hidden = true;
  toastAction = null;
}

// ───────── 측정 ─────────

function measureErrorMessage(err) {
  if (err instanceof MeasureError) {
    if (err.code === 'network') {
      return navigator.onLine === false
        ? '인터넷에 연결되어 있지 않습니다. 와이파이 연결을 확인한 뒤 다시 시도하세요.'
        : '측정 서버에 연결하지 못했습니다. 이 자리에서 와이파이가 끊겼을 수 있습니다. 연결을 확인한 뒤 다시 시도하세요.';
    }
    return err.message;
  }
  return '측정하는 중에 문제가 생겼습니다. 다시 시도하세요.';
}

async function startMeasurement(target) {
  if (state.run || !state.project || state.project.sample) return;
  const project = state.project;
  const controller = new AbortController();
  state.run = { phase: 'latency', progress: 0, mbps: NaN, controller, target };
  state.error = null;
  hideToast();
  render();
  revealPanel();

  let result;
  try {
    if (!state.backend) {
      state.backend = await detectBackend();
      renderAbout();
    }
    result = await runMeasurement({
      backend: state.backend,
      signal: controller.signal,
      onProgress: (progress) => {
        if (!state.run) return;
        state.run.phase = progress.phase;
        state.run.progress = progress.progress;
        if (progress.phase === 'download' && Number.isFinite(progress.mbps)) state.run.mbps = progress.mbps;
        updateRunDisplay();
      },
    });
    if (!(result.down > 0)) throw new MeasureError('network', '속도를 재지 못했습니다.');
  } catch (err) {
    state.run = null;
    if (!(err instanceof MeasureError && err.code === 'cancelled')) {
      state.error = { message: measureErrorMessage(err), target };
    }
    render();
    return;
  }

  state.run = null;
  if (state.project !== project) return; // 재는 사이에 모두 지웠다
  const values = {
    down: result.down,
    latency: Number.isFinite(result.latency) && result.latency > 0 ? result.latency : null,
    jitter: Number.isFinite(result.jitter) ? result.jitter : null,
    at: Date.now(),
    backend: result.backend,
  };
  let point = target.replaceId ? project.points.find((p) => p.id === target.replaceId) : null;
  if (point) {
    Object.assign(point, values);
  } else {
    point = { id: newId('pt'), x: target.x ?? null, y: target.y ?? null, label: target.label ?? '', ...values };
    project.points.push(point);
  }
  state.pending = null;
  invalidateField();
  persist();
  if (project.plan.kind === 'none') {
    state.selectedId = null;
    $('place-name').value = '';
    render();
    showToast(`${pointNames().get(point.id)} ${formatWithUnit('down', point.down)}`);
  } else {
    state.selectedId = point.id;
    render();
  }
}

function deletePoint(id) {
  const project = state.project;
  const index = project.points.findIndex((p) => p.id === id);
  if (index < 0) return;
  const name = pointNames().get(id);
  const [removed] = project.points.splice(index, 1);
  if (state.selectedId === id) state.selectedId = null;
  invalidateField();
  persist();
  render();
  showToast(`‘${name}’ 기록을 지웠습니다.`, '되돌리기', () => {
    if (state.project !== project) return;
    project.points.splice(Math.min(index, project.points.length), 0, removed);
    invalidateField();
    persist();
    render();
  });
}

/** 아래에 붙은 패널이 방금 고른 위치를 가리지 않도록 화면을 조금 올린다. */
function revealPanel() {
  const panel = $('panel');
  const card = $('map-card');
  if (panel.hidden || card.hidden) return;
  const need = card.getBoundingClientRect().bottom + 14 + panel.offsetHeight + 12 - window.innerHeight;
  if (need > 4) window.scrollBy({ top: need, behavior: reducedMotion() ? 'auto' : 'smooth' });
}

// ───────── 지도 조작 ─────────

function canvasPoint(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  return { px: event.clientX - rect.left, py: event.clientY - rect.top };
}

function pointNear(px, py) {
  if (!mapTransform) return null;
  let best = null;
  let bestDist = POINT_HIT_PX;
  for (const p of state.project.points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const [sx, sy] = mapTransform.toScreen(p.x, p.y);
    const d = Math.hypot(sx - px, sy - py);
    if (d <= bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

function onMapClick(event) {
  const project = state.project;
  if (!project || !mapTransform || state.run) return;
  const { px, py } = canvasPoint($('map-canvas'), event);
  const [x, y] = mapTransform.toPlan(px, py);
  const outsideText = project.plan.kind === 'rooms' ? '방 안쪽을 눌러 주세요.' : '평면도 안쪽을 눌러 주세요.';

  if (state.mode === 'router') {
    if (!insidePlan(project.plan, x, y)) {
      showToast(outsideText);
      return;
    }
    project.router = { x, y };
    state.mode = 'measure';
    invalidateField();
    persist();
    render();
    return;
  }

  const hit = pointNear(px, py);
  if (hit) {
    state.selectedId = hit.id;
    state.pending = null;
    state.error = null;
    render();
    revealPanel();
    return;
  }
  if (project.sample) {
    state.selectedId = null;
    render();
    return;
  }
  if (!insidePlan(project.plan, x, y)) {
    state.pending = null;
    state.selectedId = null;
    render();
    showToast(outsideText);
    return;
  }
  state.pending = { x, y };
  state.selectedId = null;
  state.error = null;
  hideToast();
  render();
  revealPanel();
}

function onMapHover(event) {
  const tip = $('map-tooltip');
  if (event.pointerType !== 'mouse' || !mapTransform || !state.project) {
    tip.hidden = true;
    return;
  }
  const { px, py } = canvasPoint($('map-canvas'), event);
  const hit = pointNear(px, py);
  let text = '';
  if (hit) {
    const parts = [pointNames().get(hit.id), formatWithUnit('down', hit.down)];
    if (Number.isFinite(hit.latency)) parts.push(formatWithUnit('latency', hit.latency));
    text = parts.join(' · ');
  } else {
    const cache = currentField();
    if (cache?.field?.ready) {
      const [x, y] = mapTransform.toPlan(px, py);
      if (insidePlan(state.project.plan, x, y)) {
        const sample = sampleField(cache.field, x, y);
        if (sample.uncertainty < 0.85) text = `추정 약 ${formatWithUnit(state.metric, sample.mean)}`;
      }
    }
  }
  tip.hidden = !text;
  if (text) {
    tip.textContent = text;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.min(mapSize.width - half - 4, Math.max(half + 4, px))}px`;
    tip.style.top = `${Math.max(40, py)}px`;
  }
}

// ───────── 방 그리기 조작 ─────────

function editorPlanPoint(event) {
  const { px, py } = canvasPoint($('editor-canvas'), event);
  const [x, y] = editorTransform.toPlan(px, py);
  return { x, y };
}

const clampTo = (v, max) => Math.min(max, Math.max(0, v));

function onEditorDown(event) {
  if (!editorTransform || (event.pointerType === 'mouse' && event.button !== 0)) return;
  const canvas = $('editor-canvas');
  canvas.setPointerCapture(event.pointerId);
  const plan = state.project.plan;
  const p = editorPlanPoint(event);
  const current = selectedRoom();
  if (current) {
    const scale = editorTransform.scale;
    const handle = handleAt(
      current, p.x, p.y, handleTolerancePx(current, scale) / scale, handleInsetPx(current, scale) / scale,
    );
    if (handle) {
      state.editor.drag = {
        type: 'resize',
        id: current.id,
        handle: handle.name,
        dx: p.x - handle.cornerX,
        dy: p.y - handle.cornerY,
        before: { ...current },
      };
      event.preventDefault();
      return;
    }
  }
  const room = roomAt(plan, p.x, p.y);
  if (room) {
    state.editor.selectedRoomId = room.id;
    state.editor.drag = { type: 'move', id: room.id, dx: p.x - room.x, dy: p.y - room.y, before: { ...room } };
  } else {
    state.editor.selectedRoomId = null;
    state.editor.drag = { type: 'draw', sx: snap(clampTo(p.x, EDIT_AREA.w)), sy: snap(clampTo(p.y, EDIT_AREA.h)) };
  }
  event.preventDefault();
  renderEditor();
}

function onEditorMove(event) {
  const drag = state.editor.drag;
  if (!drag || !editorTransform) return;
  const plan = state.project.plan;
  const p = editorPlanPoint(event);
  if (drag.type === 'draw') {
    const cx = snap(clampTo(p.x, EDIT_AREA.w));
    const cy = snap(clampTo(p.y, EDIT_AREA.h));
    const ghost = { x: Math.min(drag.sx, cx), y: Math.min(drag.sy, cy), w: Math.abs(cx - drag.sx), h: Math.abs(cy - drag.sy) };
    state.editor.ghost = ghost.w > 0 || ghost.h > 0 ? ghost : null;
  } else {
    const index = plan.rooms.findIndex((r) => r.id === drag.id);
    if (index < 0) return;
    const room = plan.rooms[index];
    plan.rooms[index] =
      drag.type === 'move'
        ? clampRoom({ ...room, x: p.x - drag.dx, y: p.y - drag.dy })
        : resizeRoom(room, drag.handle, p.x - drag.dx, p.y - drag.dy);
  }
  renderEditor();
}

function onEditorUp(event) {
  const drag = state.editor.drag;
  if (!drag) return;
  const plan = state.project.plan;
  state.editor.drag = null;
  if (drag.type === 'draw') {
    const ghost = state.editor.ghost;
    state.editor.ghost = null;
    if (event.type === 'pointerup' && ghost && ghost.w >= MIN_ROOM && ghost.h >= MIN_ROOM) {
      const room = { id: newId('room'), name: nextRoomName(plan.rooms), ...ghost };
      plan.rooms.push(room);
      state.editor.selectedRoomId = room.id;
    }
  } else if (event.type === 'pointercancel') {
    const index = plan.rooms.findIndex((r) => r.id === drag.id);
    if (index >= 0) plan.rooms[index] = drag.before;
  }
  invalidateField();
  persist();
  renderEditor();
}

// ───────── 평면도 사진 ─────────

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('이 사진은 열 수 없습니다. 다른 사진으로 해 보세요.'));
    img.src = url;
  });
}

function shrinkImage(img, maxSide, quality) {
  const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * ratio));
  const h = Math.max(1, Math.round(img.naturalHeight * ratio));
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { dataUrl: canvas.toDataURL('image/jpeg', quality), w, h };
}

async function onFileChosen(file) {
  const errorBox = $('start-error');
  errorBox.hidden = true;
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    if (file.type && !file.type.startsWith('image/')) throw new Error('사진 파일을 골라 주세요.');
    const img = await loadImage(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('이 사진은 열 수 없습니다. 다른 사진으로 해 보세요.');
    let shrunk = shrinkImage(img, 1600, 0.85);
    const project = emptyProject('image');
    project.plan = imagePlan(shrunk.dataUrl, shrunk.w, shrunk.h);
    if (!saveProject(project)) {
      // 저장 공간이 모자라면 더 작게 줄여 한 번 더 해 본다.
      shrunk = shrinkImage(img, 1000, 0.7);
      project.plan = imagePlan(shrunk.dataUrl, shrunk.w, shrunk.h);
    }
    openProject(project, 'map');
  } catch (err) {
    errorBox.textContent = err instanceof Error ? err.message : '사진을 여는 중에 문제가 생겼습니다.';
    errorBox.hidden = false;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ───────── 화면 전환 ─────────

function openProject(project, screen) {
  state.project = project;
  state.screen = screen;
  state.metric = 'down';
  state.mode = 'measure';
  state.pending = null;
  state.selectedId = null;
  state.error = null;
  state.confirmReset = false;
  state.editor = { selectedRoomId: null, drag: null, ghost: null };
  lastPanelKey = '';
  invalidateField();
  hideToast();
  persist();
  render();
  window.scrollTo(0, 0);
}

function closeProject() {
  state.run?.controller.abort();
  state.run = null;
  state.project = null;
  state.screen = 'start';
  state.saveFailed = false;
  planImage = null;
  planImageSrc = null;
  invalidateField();
  hideToast();
  clearProject();
  render();
  window.scrollTo(0, 0);
}

// ───────── 이미지 저장과 공유 ─────────

async function makeShareFile() {
  const project = state.project;
  const hasPlan = project.plan.kind !== 'none';
  const field = hasPlan ? computeField(project, state.metric) : null;
  const heat = field && field.ready ? buildHeatCanvas(field, state.metric, 'light', createCanvas) : null;
  const now = new Date();
  const canvas = buildShareCanvas({
    project,
    view: hasPlan ? currentView() : null,
    field,
    heat,
    image: planImage,
    metric: state.metric,
    names: pointNames(),
    text: describe(summarize(project.points), { names: pointNames(), hasRouter: !!project.router, hasPlan }),
    dateText: now.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' }),
    createCanvas,
  });
  const blob = await canvasToBlob(canvas);
  return new File([blob], shareFileName(now), { type: 'image/png' });
}

async function saveImage() {
  const status = $('share-status');
  try {
    const file = await makeShareFile();
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    status.textContent = `이미지를 저장했습니다 (${file.name}).`;
  } catch {
    status.textContent = '이미지를 만들지 못했습니다.';
  }
}

async function shareImage() {
  const status = $('share-status');
  try {
    const file = await makeShareFile();
    await navigator.share({ files: [file], title: '와이파이 지도' });
    status.textContent = '';
  } catch (err) {
    if (err?.name !== 'AbortError') status.textContent = '공유하지 못했습니다. ‘이미지로 저장’을 써 보세요.';
  }
}

function canShareFiles() {
  try {
    const probe = new File([new Uint8Array(1)], 'a.png', { type: 'image/png' });
    return typeof navigator.share === 'function' && navigator.canShare?.({ files: [probe] }) === true;
  } catch {
    return false;
  }
}

// ───────── 고정 문구 ─────────

function renderAbout() {
  $('about-backend').textContent =
    state.backend?.kind === 'local'
      ? '지금은 이 페이지를 띄운 집 안 컴퓨터를 상대로 잽니다. 인터넷 회선과 상관없이 와이파이 구간의 속도만 잽니다.'
      : '측정 상대는 Cloudflare의 공개 속도 측정 서버입니다. 가입한 인터넷 요금제의 속도가 상한이 되고, 서버까지 가는 길에 따라서도 값이 달라집니다.';
}

function fillChips(holder, onPick) {
  holder.replaceChildren(
    ...ROOM_CHIPS.map((name) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip';
      chip.textContent = name;
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', () => onPick(name));
      return chip;
    }),
  );
}

// ───────── 이벤트 연결 ─────────

function bindEvents() {
  // 시작 화면
  $('btn-draw').addEventListener('click', () => openProject(emptyProject('rooms'), 'editor'));
  $('btn-simple').addEventListener('click', () => openProject(emptyProject('none'), 'map'));
  $('btn-sample').addEventListener('click', () => openProject(sampleProject(), 'map'));
  $('btn-upload').addEventListener('click', () => $('file-input').click());
  $('file-input').addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    onFileChosen(file);
  });

  // 방 그리기
  const editor = $('editor-canvas');
  editor.addEventListener('pointerdown', onEditorDown);
  editor.addEventListener('pointermove', onEditorMove);
  editor.addEventListener('pointerup', onEditorUp);
  editor.addEventListener('pointercancel', onEditorUp);
  // 빠르게 끌다가 손을 떼면 브라우저가 관성 동작으로 보고 바로 다음에 누른 버튼을 무시한다.
  // 이 캔버스의 터치는 모두 직접 처리한다고 알려 그런 일을 막는다.
  for (const type of ['touchstart', 'touchmove', 'touchend']) {
    editor.addEventListener(type, (event) => event.preventDefault(), { passive: false });
  }
  $('btn-add-room').addEventListener('click', () => {
    const room = addRoom(state.project.plan);
    state.editor.selectedRoomId = room.id;
    invalidateField();
    persist();
    renderEditor();
  });
  $('room-name').addEventListener('input', (event) => {
    const room = selectedRoom();
    if (!room) return;
    room.name = event.target.value.slice(0, 12);
    persist();
    renderEditor();
  });
  $('room-name').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.target.blur();
  });
  fillChips($('room-chips'), (name) => {
    const room = selectedRoom();
    if (!room) return;
    room.name = name;
    $('room-name').value = name;
    persist();
    renderEditor();
  });
  $('btn-delete-room').addEventListener('click', () => {
    const plan = state.project.plan;
    plan.rooms = plan.rooms.filter((r) => r.id !== state.editor.selectedRoomId);
    state.editor.selectedRoomId = null;
    invalidateField();
    persist();
    renderEditor();
  });
  $('btn-editor-back').addEventListener('click', closeProject);
  $('btn-editor-done').addEventListener('click', () => {
    state.editor = { selectedRoomId: null, drag: null, ghost: null };
    state.screen = 'map';
    invalidateField();
    persist();
    render();
    window.scrollTo(0, 0);
  });

  // 지도
  $('map-canvas').addEventListener('click', onMapClick);
  $('map-canvas').addEventListener('pointermove', onMapHover);
  $('map-canvas').addEventListener('pointerleave', () => {
    $('map-tooltip').hidden = true;
  });
  $('metric-toggle').addEventListener('click', (event) => {
    const metric = event.target.closest('button')?.dataset.metric;
    if (!metric || metric === state.metric) return;
    state.metric = metric;
    invalidateField();
    render();
  });
  $('btn-router').addEventListener('click', () => {
    state.mode = state.mode === 'router' ? 'measure' : 'router';
    state.pending = null;
    state.selectedId = null;
    render();
  });
  $('btn-edit-plan').addEventListener('click', () => {
    if (state.run) return;
    state.pending = null;
    state.selectedId = null;
    state.screen = 'editor';
    render();
    window.scrollTo(0, 0);
  });

  // 측정 패널
  $('panel-add').addEventListener('submit', (event) => {
    event.preventDefault();
    const label = $('place-name').value.trim().slice(0, 12);
    $('place-name').blur();
    startMeasurement({ label });
  });
  fillChips($('place-chips'), (name) => {
    $('place-name').value = name;
  });
  $('panel-pending').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!state.pending) return;
    $('pending-label').blur();
    startMeasurement({ ...state.pending, label: $('pending-label').value.trim().slice(0, 12) });
  });
  $('btn-pending-cancel').addEventListener('click', () => {
    state.pending = null;
    render();
  });
  $('btn-run-cancel').addEventListener('click', () => state.run?.controller.abort());
  $('btn-error-close').addEventListener('click', () => {
    state.error = null;
    render();
  });
  $('btn-error-retry').addEventListener('click', () => {
    const target = state.error?.target;
    state.error = null;
    if (target) startMeasurement(target);
    else render();
  });
  $('selected-label').addEventListener('input', (event) => {
    const point = selectedPoint();
    if (!point || state.project.sample) return;
    point.label = event.target.value.slice(0, 12);
    persist();
    renderSummary();
    renderMapCard();
    renderResults();
  });
  $('selected-label').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.target.blur();
  });
  $('btn-selected-close').addEventListener('click', () => {
    state.selectedId = null;
    render();
  });
  $('btn-selected-delete').addEventListener('click', () => {
    if (state.selectedId) deletePoint(state.selectedId);
  });
  $('btn-selected-remeasure').addEventListener('click', () => {
    const point = selectedPoint();
    if (point) startMeasurement({ replaceId: point.id, x: point.x, y: point.y, label: point.label });
  });

  // 기록 표
  $('results-body').addEventListener('click', (event) => {
    const id = event.target.closest('tr')?.dataset.id;
    if (!id || state.run) return;
    state.selectedId = state.selectedId === id ? null : id;
    state.pending = null;
    state.error = null;
    render();
  });
  $('btn-save-image').addEventListener('click', saveImage);
  $('btn-share').addEventListener('click', shareImage);
  $('btn-share').hidden = !canShareFiles();

  // 예시와 초기화
  $('btn-sample-exit').addEventListener('click', closeProject);
  $('btn-reset').addEventListener('click', () => {
    state.confirmReset = true;
    render();
    $('btn-reset-cancel').focus();
  });
  $('btn-reset-cancel').addEventListener('click', () => {
    state.confirmReset = false;
    render();
  });
  $('btn-reset-confirm').addEventListener('click', closeProject);

  // 알림
  $('toast-action').addEventListener('click', () => {
    const action = toastAction;
    hideToast();
    action?.();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || state.screen !== 'map' || state.run) return;
    if (state.pending || state.selectedId || state.mode === 'router') {
      state.pending = null;
      state.selectedId = null;
      state.mode = 'measure';
      render();
    }
  });

  themeQuery.addEventListener('change', () => {
    invalidateField();
    render();
  });
  const observer = new ResizeObserver(() => {
    if (!state.project) return;
    if (state.screen === 'map') renderMapCard();
    if (state.screen === 'editor') renderEditor();
  });
  observer.observe($('map-wrap'));
  observer.observe($('editor-wrap'));
}

function init() {
  const megabytes = Math.round(DEFAULT_LIMITS.maxBytes / 1_000_000);
  for (const el of document.querySelectorAll('.data-note')) {
    el.textContent = `5초쯤 걸리고, 한 번에 최대 약 ${megabytes}MB를 내려받습니다.`;
  }
  bindEvents();
  renderAbout();

  const saved = loadProject();
  if (saved) {
    state.project = saved;
    state.screen = saved.plan.kind === 'rooms' && saved.plan.rooms.length === 0 ? 'editor' : 'map';
  }
  render();

  detectBackend().then((backend) => {
    state.backend = backend;
    renderAbout();
  });
}

init();
