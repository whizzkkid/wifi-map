import test from 'node:test';
import assert from 'node:assert/strict';
import { cholesky, solveLower, solveUpper, fitGP } from '../src/gp.js';

test('촐레스키 분해로 연립방정식을 푼다', () => {
  const A = Float64Array.from([4, 2, 0.6, 2, 5, 1, 0.6, 1, 3]);
  const L = cholesky(A, 3);
  assert.ok(L);
  const b = Float64Array.from([1, 2, 3]);
  const x = solveUpper(L, 3, solveLower(L, 3, b));
  for (let i = 0; i < 3; i++) {
    let sum = 0;
    for (let j = 0; j < 3; j++) sum += A[i * 3 + j] * x[j];
    assert.ok(Math.abs(sum - b[i]) < 1e-9);
  }
});

test('양의 정부호가 아니면 null', () => {
  assert.equal(cholesky(Float64Array.from([1, 2, 2, 1]), 2), null);
});

test('측정점이 없으면 모델도 없다', () => {
  assert.equal(fitGP([]), null);
});

test('측정점 위에서는 측정값에 가깝고 불확실성이 작다', () => {
  const samples = [
    { x: 1, y: 1, v: 2.0 },
    { x: 9, y: 1, v: 1.0 },
    { x: 5, y: 8, v: 1.5 },
  ];
  const gp = fitGP(samples, { diag: 13 });
  for (const s of samples) {
    const p = gp.predict(s.x, s.y);
    assert.ok(Math.abs(p.mean - s.v) < 0.05, `mean ${p.mean} vs ${s.v}`);
    assert.ok(p.uncertainty < 0.15, `uncertainty ${p.uncertainty}`);
  }
});

test('측정점에서 멀면 평균으로 돌아가고 불확실성이 1에 가깝다', () => {
  const gp = fitGP(
    [
      { x: 0, y: 0, v: 2 },
      { x: 1, y: 0, v: 1 },
    ],
    { diag: 10 },
  );
  const far = gp.predict(100, 100);
  assert.ok(Math.abs(far.mean - 1.5) < 1e-6);
  assert.ok(far.uncertainty > 0.999);
});

test('두 측정점 사이 값은 두 값 사이에 있다', () => {
  const gp = fitGP(
    [
      { x: 0, y: 0, v: 2 },
      { x: 4, y: 0, v: 1 },
    ],
    { diag: 10 },
  );
  const mid = gp.predict(2, 0).mean;
  assert.ok(mid > 1 && mid < 2);
  assert.ok(gp.predict(1, 0).mean > gp.predict(3, 0).mean);
});

test('같은 자리를 두 번 재도 깨지지 않고 두 값의 평균 근처를 낸다', () => {
  const gp = fitGP(
    [
      { x: 2, y: 2, v: 1.0 },
      { x: 2, y: 2, v: 1.2 },
      { x: 8, y: 8, v: 2.0 },
    ],
    { diag: 12 },
  );
  assert.ok(gp);
  const p = gp.predict(2, 2).mean;
  assert.ok(p > 1.0 && p < 1.25, `got ${p}`);
});

test('값이 모두 같아도 그 값을 그대로 낸다', () => {
  const gp = fitGP(
    [
      { x: 0, y: 0, v: 1.7 },
      { x: 3, y: 1, v: 1.7 },
      { x: 1, y: 4, v: 1.7 },
    ],
    { diag: 6 },
  );
  assert.ok(Math.abs(gp.predict(2, 2).mean - 1.7) < 1e-9);
  assert.ok(Math.abs(gp.predict(50, 50).mean - 1.7) < 1e-9);
});

test('측정점이 다섯 개 이상이면 길이 척도를 후보 중에서 고른다', () => {
  const samples = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) samples.push({ x: i, y: j, v: Math.sin(i / 3) + j / 10 });
  const gp = fitGP(samples, { diag: Math.hypot(5, 5) });
  assert.ok([0.1, 0.15, 0.22, 0.32, 0.45].includes(gp.lengthScaleRatio));
  // 부드러운 값이므로 측정하지 않은 중간 지점도 잘 맞아야 한다.
  const p = gp.predict(2.5, 2.5).mean;
  assert.ok(Math.abs(p - (Math.sin(2.5 / 3) + 0.25)) < 0.05, `got ${p}`);
});
