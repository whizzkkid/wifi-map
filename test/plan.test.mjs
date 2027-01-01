import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EDIT_AREA, snap, emptyPlan, imagePlan, clampRoom, roomAt, handleAt, handlePositions, resizeRoom,
  nextRoomName, addRoom, roomsBounds, planView, insidePlan, roomSizeText,
} from '../src/plan.js';

const room = (x, y, w, h, name = '방') => ({ id: `${x}-${y}`, name, x, y, w, h });

test('0.5 m 격자에 맞춘다', () => {
  assert.equal(snap(1.24), 1);
  assert.equal(snap(1.26), 1.5);
  assert.equal(snap(-0.2), -0);
});

test('사진 평면은 가로 100 기준으로 비율을 지킨다', () => {
  const plan = imagePlan('data:image/png;base64,AA', 800, 600);
  assert.equal(plan.w, 100);
  assert.equal(plan.h, 75);
  assert.equal(plan.kind, 'image');
});

test('방은 작업 영역 안에 머물고 최소 크기를 지킨다', () => {
  const r = clampRoom(room(-3, 50, 0.2, 100));
  assert.equal(r.x, 0);
  assert.equal(r.w, 1);
  assert.equal(r.h, EDIT_AREA.h);
  assert.equal(r.y, 0);
  const moved = clampRoom(room(11.3, 12.8, 3, 2));
  assert.equal(moved.x + moved.w, EDIT_AREA.w);
  assert.equal(moved.y + moved.h, EDIT_AREA.h);
});

test('겹친 곳에서는 나중에 그린 방이 잡힌다', () => {
  const plan = emptyPlan('rooms');
  plan.rooms.push(room(0, 0, 4, 4, '아래'), room(2, 2, 4, 4, '위'));
  assert.equal(roomAt(plan, 1, 1).name, '아래');
  assert.equal(roomAt(plan, 3, 3).name, '위');
  assert.equal(roomAt(plan, 10, 10), null);
});

test('모서리 손잡이는 방 안쪽에서만 잡힌다', () => {
  const r = room(2, 2, 4, 3);
  assert.equal(handleAt(r, 2.1, 2.1, 0.5).name, 'nw');
  assert.deepEqual(handleAt(r, 5.8, 4.9, 0.5), { name: 'se', cornerX: 6, cornerY: 5 });
  assert.equal(handleAt(r, 4, 3.5, 0.5), null, '가운데는 손잡이가 아니다');
  // 모서리 바로 바깥은 옆방을 그리기 시작하는 자리다.
  assert.equal(handleAt(r, 6.1, 2.1, 0.5), null);
  assert.equal(handleAt(r, 1.9, 1.9, 0.5), null);
});

test('손잡이를 안쪽으로 들여 놓으면 그 자리 근처에서 잡힌다', () => {
  const r = room(2, 2, 4, 3);
  assert.equal(handleAt(r, 2.4, 2.4, 0.3, 0.3).name, 'nw');
  assert.equal(handleAt(r, 5.5, 2.5, 0.3, 0.3).name, 'ne');
  assert.equal(handleAt(r, 3, 3, 0.3, 0.3), null);
  assert.deepEqual(handlePositions(r, 0.5), [[2.5, 2.5], [5.5, 2.5], [2.5, 4.5], [5.5, 4.5]]);
});

test('손잡이를 끌면 반대쪽 모서리는 그대로다', () => {
  const r = room(2, 2, 4, 3);
  const bigger = resizeRoom(r, 'se', 8.2, 7.1);
  assert.deepEqual([bigger.x, bigger.y, bigger.w, bigger.h], [2, 2, 6, 5]);
  const fromNw = resizeRoom(r, 'nw', 1, 0.4);
  assert.deepEqual([fromNw.x, fromNw.y, fromNw.w, fromNw.h], [1, 0.5, 5, 4.5]);
  assert.equal(fromNw.x + fromNw.w, 6);
  assert.equal(fromNw.y + fromNw.h, 5);
});

test('손잡이를 반대쪽 너머로 끌어도 뒤집히지 않는다', () => {
  const r = resizeRoom(room(2, 2, 4, 3), 'nw', 20, 20);
  assert.equal(r.w, 1);
  assert.equal(r.h, 1);
  assert.equal(r.x, 5);
  assert.equal(r.y, 4);
});

test('방 이름은 겹치지 않게 차례로 붙는다', () => {
  assert.equal(nextRoomName([]), '거실');
  assert.equal(nextRoomName([{ name: '거실' }]), '안방');
  const many = ['거실', '안방', '방 2', '방 3', '주방', '화장실', '현관', '베란다'].map((name) => ({ name }));
  assert.equal(nextRoomName(many), '방 9');
});

test('새 방은 빈자리에 놓인다', () => {
  const plan = emptyPlan('rooms');
  const a = addRoom(plan);
  const b = addRoom(plan);
  assert.equal(plan.rooms.length, 2);
  const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  assert.equal(overlap, false);
  assert.notEqual(a.name, b.name);
  assert.notEqual(a.id, b.id);
});

test('보는 범위: 그릴 때는 전체, 볼 때는 방과 측정점을 감싼다', () => {
  const plan = emptyPlan('rooms');
  assert.deepEqual(planView(plan), { x: 0, y: 0, w: EDIT_AREA.w, h: EDIT_AREA.h });
  plan.rooms.push(room(2, 3, 4, 3), room(6, 3, 3, 5));
  assert.deepEqual(roomsBounds(plan.rooms), { x: 2, y: 3, w: 7, h: 5 });
  assert.deepEqual(planView(plan, { editing: true }), { x: 0, y: 0, w: EDIT_AREA.w, h: EDIT_AREA.h });
  const view = planView(plan);
  assert.ok(view.x < 2 && view.y < 3 && view.x + view.w > 9 && view.y + view.h > 8);
  const wider = planView(plan, { extra: [{ x: 11, y: 1 }, null, { x: NaN, y: 2 }] });
  assert.ok(wider.x + wider.w > 11 && wider.y < 1);
});

test('측정할 수 있는 곳', () => {
  const rooms = emptyPlan('rooms');
  rooms.rooms.push(room(1, 1, 3, 3));
  assert.equal(insidePlan(rooms, 2, 2), true);
  assert.equal(insidePlan(rooms, 8, 8), false);
  const image = imagePlan('data:image/png;base64,AA', 100, 50);
  assert.equal(insidePlan(image, 50, 25), true);
  assert.equal(insidePlan(image, 50, 60), false);
  assert.equal(insidePlan(emptyPlan('none'), 1, 1), false);
});

test('방 크기 글', () => {
  assert.equal(roomSizeText(room(0, 0, 4, 3.5)), '4 × 3.5 m');
});
