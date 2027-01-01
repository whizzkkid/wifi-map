// 측정점 몇 개로 평면 전체의 값을 추정하는 가우시안 프로세스 회귀.
// 값(mean)과 함께 "얼마나 모르는지"(uncertainty, 0~1)를 돌려준다.
// 불확실성이 큰 곳은 지도에서 색을 칠하지 않고, 다음 측정 위치 추천에 쓴다.

const DEFAULT_LENGTH_SCALE = 0.25; // 평면 대각선 길이에 대한 비율
const CANDIDATE_LENGTH_SCALES = [0.1, 0.15, 0.22, 0.32, 0.45];
const MIN_VARIANCE = 0.01;

/** 대칭 양의 정부호 행렬 A(n×n, 행 우선)의 촐레스키 분해. 실패하면 null. */
export function cholesky(A, n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i * n + j];
      for (let k = 0; k < j; k++) sum -= L[i * n + k] * L[j * n + k];
      if (i === j) {
        if (!(sum > 0)) return null;
        L[i * n + j] = Math.sqrt(sum);
      } else {
        L[i * n + j] = sum / L[j * n + j];
      }
    }
  }
  return L;
}

/** L y = b 를 푼다 (전진 대입). */
export function solveLower(L, n, b) {
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= L[i * n + k] * y[k];
    y[i] = sum / L[i * n + i];
  }
  return y;
}

/** Lᵀ x = y 를 푼다 (후진 대입). */
export function solveUpper(L, n, y) {
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) sum -= L[k * n + i] * x[k];
    x[i] = sum / L[i * n + i];
  }
  return x;
}

function buildModel(xs, ys, resid, n, lengthScale, lambda, variance) {
  const inv2l2 = 1 / (2 * lengthScale * lengthScale);
  const A = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      const dx = xs[i] - xs[j];
      const dy = ys[i] - ys[j];
      const k = Math.exp(-(dx * dx + dy * dy) * inv2l2);
      A[i * n + j] = k;
      A[j * n + i] = k;
    }
    A[i * n + i] += lambda;
  }
  const L = cholesky(A, n);
  if (!L) return null;
  const alpha = solveUpper(L, n, solveLower(L, n, resid));
  let quad = 0;
  let logDet = 0;
  for (let i = 0; i < n; i++) {
    quad += resid[i] * alpha[i];
    logDet += Math.log(L[i * n + i]);
  }
  // K = variance · A 일 때의 로그 주변우도 (길이 척도 비교용, 공통 상수 제외)
  const logLik = -quad / (2 * variance) - logDet;
  return { L, alpha, logLik, inv2l2 };
}

/**
 * @param {{x:number,y:number,v:number}[]} samples  v는 이미 변환된 값(예: log10 Mbps)
 * @param {{diag?:number, noiseSd?:number, lengthScale?:number}} [opts]
 *   diag: 평면 대각선 길이(좌표 정규화용), noiseSd: v 단위의 측정 잡음,
 *   lengthScale: 대각선 대비 비율로 고정하고 싶을 때
 */
export function fitGP(samples, opts = {}) {
  const n = samples.length;
  if (!n) return null;
  const diag = opts.diag > 0 ? opts.diag : 1;
  const noiseSd = opts.noiseSd ?? 0.04;

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    xs[i] = samples[i].x / diag;
    ys[i] = samples[i].y / diag;
    mean += samples[i].v;
  }
  mean /= n;
  const resid = new Float64Array(n);
  let variance = 0;
  for (let i = 0; i < n; i++) {
    resid[i] = samples[i].v - mean;
    variance += resid[i] * resid[i];
  }
  variance = Math.max(variance / n, MIN_VARIANCE);
  const lambda = Math.max((noiseSd * noiseSd) / variance, 1e-4);

  let lengthScale = opts.lengthScale ?? DEFAULT_LENGTH_SCALE;
  let model = null;
  if (opts.lengthScale == null && n >= 5) {
    for (const candidate of CANDIDATE_LENGTH_SCALES) {
      const m = buildModel(xs, ys, resid, n, candidate, lambda, variance);
      if (m && (!model || m.logLik > model.logLik)) {
        model = m;
        lengthScale = candidate;
      }
    }
  }
  if (!model) model = buildModel(xs, ys, resid, n, lengthScale, lambda, variance);
  if (!model) {
    // 수치적으로 분해가 안 되면 잡음을 키워 다시 시도한다.
    model = buildModel(xs, ys, resid, n, lengthScale, lambda + 1e-2, variance);
  }
  if (!model) return null;

  const { L, alpha, inv2l2 } = model;
  const k = new Float64Array(n);

  function predict(x, y) {
    const px = x / diag;
    const py = y / diag;
    let m = mean;
    for (let i = 0; i < n; i++) {
      const dx = px - xs[i];
      const dy = py - ys[i];
      k[i] = Math.exp(-(dx * dx + dy * dy) * inv2l2);
      m += k[i] * alpha[i];
    }
    const w = solveLower(L, n, k);
    let q = 0;
    for (let i = 0; i < n; i++) q += w[i] * w[i];
    const uncertainty = Math.sqrt(Math.min(1, Math.max(0, 1 - q)));
    return { mean: m, uncertainty };
  }

  return { predict, n, mean, lengthScale: lengthScale * diag, lengthScaleRatio: lengthScale };
}
