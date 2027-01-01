import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, describe, median, pointName, withParticle, ENOUGH_MBPS } from '../src/summary.js';

const pt = (id, down) => ({ id, label: id, down });
const ctx = (points, extra = {}) => ({
  names: new Map(points.map((p) => [p.id, p.label])),
  hasRouter: false,
  hasPlan: true,
  ...extra,
});

test('중앙값', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.ok(Number.isNaN(median([])));
});

test('이름이 없으면 순번으로 부른다', () => {
  assert.equal(pointName({ label: '  ' }, 2), '측정 3');
  assert.equal(pointName({ label: ' 거실 ' }, 0), '거실');
});

test('측정이 없을 때', () => {
  const s = summarize([]);
  assert.equal(s.verdict, 'empty');
  assert.match(describe(s, ctx([])).detail, /지도에서 누르세요/);
  assert.match(describe(s, ctx([], { hasPlan: false })).detail, /첫 측정을 추가/);
});

test('속도 값이 없는 기록은 세지 않는다', () => {
  assert.equal(summarize([{ id: 'a', down: NaN }, { id: 'b', down: 0 }]).verdict, 'empty');
});

test('한 곳만 쟀을 때는 비교하지 않는다', () => {
  const points = [pt('거실', 88.4)];
  const s = summarize(points);
  assert.equal(s.verdict, 'few');
  const text = describe(s, ctx(points));
  assert.equal(text.headline, '거실 88 Mbps');
  assert.equal(text.advice, '');
});

test('모두 기준 이상', () => {
  const points = [pt('거실', 180), pt('안방', 90), pt('방 2', 40)];
  const s = summarize(points);
  assert.equal(s.verdict, 'all-good');
  assert.equal(s.fastest.id, '거실');
  assert.equal(s.slowest.id, '방 2');
  assert.equal(s.percent, 22);
  assert.equal(s.uneven, true);
  const text = describe(s, ctx(points));
  assert.match(text.headline, new RegExp(`${ENOUGH_MBPS} Mbps 이상`));
  assert.match(text.advice, /22% 수준/);
});

test('모두 기준 이상이고 차이도 작으면 조언이 없다', () => {
  const points = [pt('거실', 100), pt('안방', 80)];
  const text = describe(summarize(points), ctx(points));
  assert.equal(text.advice, '');
});

test('모두 기준 미만이면 회선이나 공유기를 의심하라고 한다', () => {
  const points = [pt('거실', 12), pt('안방', 6)];
  const s = summarize(points);
  assert.equal(s.verdict, 'all-slow');
  assert.match(describe(s, ctx(points)).advice, /인터넷 회선이나 공유기/);
});

test('일부만 느리면 그곳을 짚는다', () => {
  const points = [pt('거실', 150), pt('방 2', 7.46), pt('안방', 60)];
  const s = summarize(points);
  assert.equal(s.verdict, 'weak-spot');
  assert.equal(s.percent, 5);
  const text = describe(s, ctx(points));
  assert.equal(text.headline, '방 2 쪽이 느립니다');
  assert.match(text.detail, /거실\(150 Mbps\)/);
  assert.match(text.detail, /방 2\(7\.5 Mbps\)/);
  assert.match(text.advice, /공유기 위치를 표시/);
  assert.doesNotMatch(describe(s, ctx(points, { hasRouter: true })).advice, /공유기 위치를 표시/);
});

test('경계값: 기준과 같으면 충분한 것으로 본다', () => {
  assert.equal(summarize([pt('a', 25), pt('b', 40)]).verdict, 'all-good');
  assert.equal(summarize([pt('a', 24.9), pt('b', 40)]).verdict, 'weak-spot');
  assert.equal(summarize([pt('a', 24.9), pt('b', 24.95)]).verdict, 'all-slow');
});

test('이름 끝소리에 맞는 조사를 붙인다', () => {
  assert.equal(withParticle('거실', '은', '는'), '거실은');
  assert.equal(withParticle('주방', '은', '는'), '주방은');
  assert.equal(withParticle('창가', '은', '는'), '창가는');
  assert.equal(withParticle('베란다 ', '은', '는'), '베란다는');
  assert.equal(withParticle('방 2', '은', '는'), '방 2는');
  assert.equal(withParticle('방 3', '은', '는'), '방 3은');
  assert.equal(withParticle('측정 10', '은', '는'), '측정 10은');
  assert.equal(withParticle('PC', '은', '는'), 'PC은(는)');
});

test('문장에 들어간 조사가 이름에 맞는다', () => {
  const a = [pt('거실', 150), pt('방 2 창가', 7)];
  assert.match(describe(summarize(a), ctx(a)).detail, /방 2 창가는 거실의/);
  const b = [pt('거실', 150), pt('작은방', 7)];
  assert.match(describe(summarize(b), ctx(b)).detail, /작은방은 거실의/);
});
