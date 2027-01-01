import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEY, emptyProject, normalizeProject, loadProject, saveProject, clearProject,
  defaultLabel, hasMixedBackends, sampleProject,
} from '../src/store.js';
import { insidePlan } from '../src/plan.js';

function fakeStorage({ failOnSet = false } = {}) {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failOnSet) throw new Error('QuotaExceededError');
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
  };
}

test('저장했다가 다시 읽으면 같은 내용이다', () => {
  const storage = fakeStorage();
  const project = emptyProject('rooms');
  project.plan.rooms.push({ id: 'r1', name: '거실', x: 1, y: 1, w: 4, h: 3 });
  project.points.push({ id: 'p1', x: 2, y: 2, label: '거실', down: 88.5, latency: 12, jitter: 1.5, at: 1700000000000, backend: 'internet' });
  project.router = { x: 1.5, y: 1.5 };
  assert.equal(saveProject(project, storage), true);
  assert.deepEqual(loadProject(storage), project);
});

test('예시 데이터는 저장하지 않는다', () => {
  const storage = fakeStorage();
  storage.setItem(STORAGE_KEY, '{"old":true}');
  assert.equal(saveProject(sampleProject(), storage), true);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test('저장 공간이 모자라거나 없으면 false', () => {
  assert.equal(saveProject(emptyProject('none'), fakeStorage({ failOnSet: true })), false);
  assert.equal(saveProject(emptyProject('none'), null), false);
  assert.equal(loadProject(null), null);
  clearProject(null);
});

test('깨진 저장 내용은 버린다', () => {
  const storage = fakeStorage();
  storage.setItem(STORAGE_KEY, '{not json');
  assert.equal(loadProject(storage), null);
  assert.equal(normalizeProject(null), null);
  assert.equal(normalizeProject({ plan: { kind: '이상한값' } }), null);
  assert.equal(normalizeProject({ plan: { kind: 'image', image: 'javascript:alert(1)', w: 100, h: 50 } }), null);
  assert.equal(normalizeProject({ plan: { kind: 'image', image: 'data:image/png;base64,AA', w: 0, h: 50 } }), null);
});

test('모양이 맞지 않는 항목만 골라 버린다', () => {
  const project = normalizeProject({
    plan: {
      kind: 'rooms',
      rooms: [{ id: 'ok', name: '거실', x: 1, y: 1, w: 3, h: 3 }, { x: 'a', y: 1, w: 3, h: 3 }, { x: 1, y: 1, w: -1, h: 3 }, null],
    },
    points: [
      { id: 'a', x: 2, y: 2, down: 50, latency: 10, label: '거실', backend: 'local' },
      { id: 'b', x: 2, y: 2, down: 'fast' },
      { id: 'c', down: 50 },
      { id: 'd', x: 2, y: 2, down: 30, latency: -4, jitter: 'x', label: 42 },
    ],
    router: { x: 'left', y: 2 },
    sample: 'yes',
  });
  assert.equal(project.plan.rooms.length, 1);
  assert.deepEqual(project.points.map((p) => p.id), ['a', 'd']);
  assert.equal(project.points[0].backend, 'local');
  assert.equal(project.points[1].latency, null);
  assert.equal(project.points[1].jitter, null);
  assert.equal(project.points[1].label, '');
  assert.equal(project.points[1].backend, 'internet');
  assert.equal(project.router, null);
  assert.equal(project.sample, false);
});

test('평면 없는 모드에서는 위치 없는 기록을 그대로 둔다', () => {
  const project = normalizeProject({ plan: { kind: 'none' }, points: [{ id: 'a', label: '거실', down: 40 }], router: { x: 1, y: 1 } });
  assert.equal(project.points.length, 1);
  assert.equal(project.points[0].x, null);
  assert.equal(project.router, null);
});

test('이름은 20자까지만 남긴다', () => {
  const long = '가'.repeat(50);
  const project = normalizeProject({ plan: { kind: 'none' }, points: [{ label: long, down: 10 }] });
  assert.equal(project.points[0].label.length, 20);
});

test('기본 이름은 방 이름이고 겹치면 번호가 붙는다', () => {
  const project = emptyProject('rooms');
  project.plan.rooms.push({ id: 'r1', name: '거실', x: 1, y: 1, w: 4, h: 3 });
  assert.equal(defaultLabel(project, 2, 2), '거실');
  project.points.push({ id: 'p1', x: 2, y: 2, label: '거실', down: 10 });
  assert.equal(defaultLabel(project, 3, 2), '거실 2');
  project.points.push({ id: 'p2', x: 3, y: 2, label: '거실 2', down: 10 });
  assert.equal(defaultLabel(project, 3, 3), '거실 3');
  assert.equal(defaultLabel(project, 9, 9), '');
  assert.equal(defaultLabel(emptyProject('image'), 1, 1), '');
});

test('측정 대상이 섞였는지', () => {
  const project = emptyProject('none');
  assert.equal(hasMixedBackends(project), false);
  project.points.push({ backend: 'internet' }, { backend: 'internet' });
  assert.equal(hasMixedBackends(project), false);
  project.points.push({ backend: 'local' });
  assert.equal(hasMixedBackends(project), true);
});

test('예시 데이터는 모양이 온전하고 모든 점이 방 안에 있다', () => {
  const sample = sampleProject();
  assert.equal(sample.sample, true);
  assert.deepEqual(normalizeProject(JSON.parse(JSON.stringify(sample))), sample);
  for (const p of sample.points) assert.ok(insidePlan(sample.plan, p.x, p.y), p.label);
  assert.ok(insidePlan(sample.plan, sample.router.x, sample.router.y));
  assert.equal(new Set(sample.points.map((p) => p.label)).size, sample.points.length);
});
