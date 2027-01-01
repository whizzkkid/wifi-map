import test from 'node:test';
import assert from 'node:assert/strict';
import { computeField, computeHint, sampleField, mappablePoints, MIN_POINTS_FOR_MAP } from '../src/field.js';
import { emptyProject, sampleProject } from '../src/store.js';
import { imagePlan, roomAt, planView } from '../src/plan.js';

const pt = (x, y, down, latency = 10) => ({ id: `${x}-${y}`, x, y, label: '', down, latency, at: 0, backend: 'internet' });

function twoRoomProject() {
  const project = emptyProject('rooms');
  project.plan.rooms = [
    { id: 'a', name: '거실', x: 1, y: 1, w: 5, h: 5 },
    { id: 'b', name: '방', x: 6, y: 1, w: 5, h: 5 },
  ];
  return project;
}

test('평면이 없거나 측정점이 없으면 지도도 없다', () => {
  assert.equal(computeField(emptyProject('none'), 'down'), null);
  assert.equal(computeField(twoRoomProject(), 'down'), null);
});

test('지도에 쓸 수 없는 측정점은 걸러낸다', () => {
  const project = twoRoomProject();
  project.points = [pt(2, 2, 100), { ...pt(3, 3, 50), x: null }, { ...pt(4, 4, 50), down: 0 }, { ...pt(5, 5, 30), latency: null }];
  // 속도 지도: 위치가 없는 점과 속도가 0인 점이 빠진다.
  assert.deepEqual(mappablePoints(project, 'down').map((p) => p.down), [100, 30]);
  // 지연 지도: 위치가 없는 점과 지연 값이 없는 점이 빠진다.
  assert.deepEqual(mappablePoints(project, 'latency').map((p) => p.x), [2, 4]);
});

test('측정점 근처는 측정값에 가깝고, 방 밖은 안쪽으로 치지 않는다', () => {
  const project = twoRoomProject();
  project.points = [pt(2, 2, 200), pt(5, 5, 120), pt(9, 3, 8)];
  const field = computeField(project, 'down');
  assert.equal(field.ready, true);
  assert.equal(field.count, 3);
  const near = sampleField(field, 2, 2);
  assert.ok(near.inside);
  assert.ok(near.mean > 150 && near.mean < 260, `near ${near.mean}`);
  assert.ok(near.uncertainty < 0.3);
  const slow = sampleField(field, 9, 3);
  assert.ok(slow.mean > 5 && slow.mean < 14, `slow ${slow.mean}`);
  assert.ok(near.mean > slow.mean);
  const outside = sampleField(field, 6, 0.6);
  assert.equal(outside.inside, false);
});

test('추정값은 잰 값의 범위를 벗어나지 않는다', () => {
  const project = twoRoomProject();
  // 가까이에서 값이 크게 다른 점들은 그 사이를 메울 때 값이 튀기 쉽다.
  project.points = [pt(2, 2, 300), pt(3, 2, 1), pt(9, 4, 250), pt(10, 2, 0.5), pt(4, 2, 280), pt(5, 2, 2)];
  for (const metric of ['down', 'latency']) {
    project.points.forEach((p, i) => { p.latency = 5 + i * 30; });
    const field = computeField(project, metric);
    const values = project.points.map((p) => p[metric]);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    for (const v of field.mean) assert.ok(v >= lo * 0.999 && v <= hi * 1.001 && Number.isFinite(v), `${metric} ${v}`);
  }
});

test('아직 재지 않은 방이 있으면 그 방 한가운데를 권한다', () => {
  const project = twoRoomProject();
  project.points = [pt(2, 2, 200), pt(4, 4, 150)];
  const field = computeField(project, 'down');
  assert.equal(field.ready, false);
  assert.ok(field.count < MIN_POINTS_FOR_MAP);
  assert.deepEqual(
    { x: field.hint.x, y: field.hint.y, reason: field.hint.reason, room: field.hint.room },
    { x: 8.5, y: 3.5, reason: 'room', room: '방' },
  );
});

test('재지 않은 방이 여럿이면 잰 곳에서 가장 먼 방부터 권한다', () => {
  const project = twoRoomProject();
  project.plan.rooms.push({ id: 'c', name: '끝방', x: 1, y: 6, w: 4, h: 4 }, { id: 'd', name: '옆방', x: 6, y: 6, w: 5, h: 4 });
  project.points = [pt(2, 2, 100)];
  const hint = computeHint(project, planView(project.plan));
  assert.equal(hint.room, '옆방');
});

test('권하는 자리는 보여 주는 값(속도, 지연)과 상관없이 같다', () => {
  const project = twoRoomProject();
  project.points = [pt(2, 2, 200, 5), pt(4, 4, 15, 80), pt(9, 2, 90, 30)];
  assert.deepEqual(computeField(project, 'down').hint, computeField(project, 'latency').hint);
});

test('방마다 쟀어도 잰 곳에서 먼 자리가 남아 있으면 그곳을 권한다', () => {
  const project = twoRoomProject();
  project.plan.rooms = [{ id: 'a', name: '긴 거실', x: 1, y: 1, w: 10, h: 4 }];
  project.points = [pt(2, 3, 100)];
  const hint = computeHint(project, planView(project.plan));
  assert.equal(hint.reason, 'gap');
  assert.ok(hint.x > 9 && hint.x <= 10.25, `x ${hint.x}`); // 반대쪽 끝, 벽에서는 떨어진 자리
  assert.ok(hint.y >= 1.75 && hint.y <= 4.25, `y ${hint.y}`);
  assert.ok(hint.distance > 7);
});

test('촘촘하게 재면 더 잴 곳을 권하지 않는다', () => {
  const project = twoRoomProject();
  for (let x = 1.5; x <= 10.5; x += 1) for (let y = 1.5; y <= 5.5; y += 1) project.points.push(pt(x, y, 50 + x));
  const field = computeField(project, 'down', { maxCells: 24 });
  assert.equal(field.hint, null);
});

test('잰 곳이 없거나 평면이 없으면 권할 자리도 없다', () => {
  const project = twoRoomProject();
  assert.equal(computeHint(project, planView(project.plan)), null);
  const simple = emptyProject('none');
  simple.points = [{ id: 'a', x: null, y: null, down: 30 }];
  assert.equal(computeHint(simple, { x: 0, y: 0, w: 1, h: 1 }), null);
});

test('사진 평면에서는 가장자리를 권하지 않는다', () => {
  const project = emptyProject('image');
  project.plan = imagePlan('data:image/png;base64,AA', 1000, 800);
  project.points = [pt(50, 40, 80)];
  const field = computeField(project, 'down');
  assert.equal(field.hint.reason, 'gap');
  assert.ok(field.hint.x >= 10 && field.hint.x <= 90);
  assert.ok(field.hint.y >= 8 && field.hint.y <= 72);
});

test('격자 크기는 긴 쪽 기준 칸 수를 넘지 않는다', () => {
  const field = computeField(sampleProject(), 'down', { maxCells: 40 });
  assert.ok(field.gw <= 41 && field.gh <= 41);
  assert.equal(field.mean.length, field.gw * field.gh);
  assert.equal(field.unc.length, field.gw * field.gh);
});

test('예시 데이터에서 지연 시간 지도도 만들 수 있다', () => {
  const field = computeField(sampleProject(), 'latency');
  assert.equal(field.ready, true);
  const fast = sampleField(field, 3, 3).mean;
  const slow = sampleField(field, 10, 10).mean;
  assert.ok(fast < slow);
});
