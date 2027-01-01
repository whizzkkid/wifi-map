import test from 'node:test';
import assert from 'node:assert/strict';
import {
  METRICS, scaleRgb, valueToT, valueRgb, rgbToOklab, oklabToRgb, hexToRgb,
  legendGradient, tickPosition, formatValue, formatWithUnit,
} from '../src/colors.js';

test('OKLab 변환은 왕복해도 같은 색이다', () => {
  for (const hex of ['#000000', '#ffffff', '#a8261f', '#2370cd', '#efefef', '#383838']) {
    const rgb = hexToRgb(hex);
    assert.deepEqual(oklabToRgb(rgbToOklab(rgb)), rgb);
  }
});

test('속도는 기준값에서 가운데, 빠를수록 1에 가깝다', () => {
  assert.equal(valueToT('down', METRICS.down.mid), 0.5);
  assert.equal(valueToT('down', 0.1), 0);
  assert.equal(valueToT('down', 5000), 1);
  let prev = -1;
  for (const v of [2, 5, 10, 25, 50, 100, 300]) {
    const t = valueToT('down', v);
    assert.ok(t > prev);
    prev = t;
  }
});

test('지연 시간은 짧을수록 좋다', () => {
  assert.equal(valueToT('latency', METRICS.latency.mid), 0.5);
  assert.ok(valueToT('latency', 12) > valueToT('latency', 120));
  assert.equal(valueToT('latency', 1), 1);
  assert.equal(valueToT('latency', 999), 0);
});

test('잘못된 값은 가운데로 둔다', () => {
  assert.equal(valueToT('down', NaN), 0.5);
  assert.equal(valueToT('down', -3), 0.5);
  assert.equal(valueToT('없는지표', 10), 0.5);
});

for (const mode of ['light', 'dark']) {
  test(`${mode}: 가운데는 무채색이고 양 끝은 붉은 쪽과 푸른 쪽이다`, () => {
    const [r, g, b] = scaleRgb(0.5, mode);
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) <= 2);
    const bad = scaleRgb(0, mode);
    const good = scaleRgb(1, mode);
    assert.ok(bad[0] > bad[2], '나쁜 쪽은 붉다');
    assert.ok(good[2] > good[0], '좋은 쪽은 푸르다');
  });

  test(`${mode}: 가운데에서 멀어질수록 밝기가 한 방향으로 변한다`, () => {
    const lightness = (t) => rgbToOklab(scaleRgb(t, mode))[0];
    const sign = mode === 'light' ? -1 : 1; // 밝은 화면은 끝이 짙고, 어두운 화면은 끝이 밝다
    for (const dir of [-1, 1]) {
      let prev = lightness(0.5);
      for (let k = 1; k <= 10; k++) {
        const L = lightness(0.5 + (dir * k) / 20);
        assert.ok(sign * (L - prev) > 0, `${mode} dir ${dir} step ${k}`);
        prev = L;
      }
    }
  });
}

test('범례 그라디언트와 눈금 위치', () => {
  const css = legendGradient('light', 4);
  assert.ok(css.startsWith('linear-gradient(to right, rgb('));
  assert.equal(css.split('%').length - 1, 5);
  assert.equal(tickPosition('down', 25), 50);
  assert.equal(tickPosition('down', 2), 0);
  assert.equal(tickPosition('latency', 10), 100);
});

test('숫자 표기', () => {
  assert.equal(formatValue('down', 182.4), '182');
  assert.equal(formatValue('down', 41.6), '42');
  assert.equal(formatValue('down', 7.46), '7.5');
  assert.equal(formatValue('down', 0.84), '0.8');
  assert.equal(formatValue('latency', 12.4), '12');
  assert.equal(formatValue('down', NaN), '–');
  assert.equal(formatWithUnit('down', 7.46), '7.5 Mbps');
  assert.equal(formatWithUnit('latency', 33.7), '34 ms');
  assert.deepEqual(valueRgb('down', 25), scaleRgb(0.5));
});
