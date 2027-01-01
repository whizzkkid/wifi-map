// 지도 색과 수치 표기. 느림(붉은 계열) ↔ 기준값(회색) ↔ 빠름(푸른 계열)의 양방향 색 척도.
// 붉은색과 초록색을 함께 쓰지 않아 색각 이상이 있어도 방향을 구분할 수 있다.

export const METRICS = {
  down: {
    key: 'down',
    label: '다운로드 속도',
    short: '속도',
    unit: 'Mbps',
    lo: 2,
    mid: 25,
    hi: 300,
    higherIsBetter: true,
    ticks: [2, 10, 25, 100, 300],
    badWord: '느림',
    goodWord: '빠름',
  },
  latency: {
    key: 'latency',
    label: '지연 시간',
    short: '지연',
    unit: 'ms',
    lo: 10,
    mid: 40,
    hi: 160,
    higherIsBetter: false,
    ticks: [10, 20, 40, 80, 160],
    badWord: '지연 김',
    goodWord: '지연 짧음',
  },
};

// t = 0(나쁨) → 0.5(기준) → 1(좋음). 가운데는 색이 없는 회색이다.
// 밝은 화면에서는 양 끝이 짙고, 어두운 화면에서는 양 끝이 밝다.
const STOPS = {
  light: ['#a8261f', '#d9503f', '#ec8570', '#f4bcae', '#efefef', '#a9cdf6', '#5fa3ee', '#2370cd', '#0f4a96'],
  dark: ['#ff9a86', '#ea6a55', '#b4493a', '#6e3a33', '#383838', '#2c4c73', '#2f6cb5', '#4f96e8', '#9cc9ff'],
};

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v) {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, c)) * 255);
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToOklab([r, g, b]) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToRgb([L, a, b]) {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const STOPS_LAB = {
  light: STOPS.light.map((hex) => rgbToOklab(hexToRgb(hex))),
  dark: STOPS.dark.map((hex) => rgbToOklab(hexToRgb(hex))),
};

/** t(0~1)를 [r,g,b]로. OKLab에서 보간해 밝기가 고르게 변한다. */
export function scaleRgb(t, mode = 'light') {
  const stops = STOPS_LAB[mode] ?? STOPS_LAB.light;
  const clamped = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0.5));
  const pos = clamped * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(pos));
  const f = pos - i;
  const a = stops[i];
  const b = stops[i + 1];
  return oklabToRgb([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]);
}

/** 측정값을 색 척도 위치(0 나쁨 ~ 1 좋음)로. 기준값 양쪽을 각각 로그 간격으로 편다. */
export function valueToT(metricKey, value) {
  const m = METRICS[metricKey];
  if (!m || !(value > 0)) return 0.5;
  const v = Math.min(m.hi, Math.max(m.lo, value));
  const t =
    v <= m.mid
      ? (0.5 * Math.log(v / m.lo)) / Math.log(m.mid / m.lo)
      : 0.5 + (0.5 * Math.log(v / m.mid)) / Math.log(m.hi / m.mid);
  return m.higherIsBetter ? t : 1 - t;
}

export function valueRgb(metricKey, value, mode = 'light') {
  return scaleRgb(valueToT(metricKey, value), mode);
}

export function rgbCss([r, g, b], alpha = 1) {
  return alpha >= 1 ? `rgb(${r} ${g} ${b})` : `rgb(${r} ${g} ${b} / ${alpha})`;
}

/** 범례용 CSS 그라디언트. 왼쪽이 나쁨, 오른쪽이 좋음. */
export function legendGradient(mode = 'light', steps = 16) {
  const parts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    parts.push(`${rgbCss(scaleRgb(t, mode))} ${(t * 100).toFixed(1)}%`);
  }
  return `linear-gradient(to right, ${parts.join(', ')})`;
}

/** 범례 눈금의 가로 위치(0~100%). 왼쪽이 나쁨이므로 지연 시간은 큰 값이 왼쪽에 온다. */
export function tickPosition(metricKey, value) {
  return valueToT(metricKey, value) * 100;
}

/** 지도와 표에 쓰는 짧은 숫자 표기. */
export function formatValue(metricKey, value) {
  if (!Number.isFinite(value)) return '–';
  if (metricKey === 'down') {
    if (value >= 10) return String(Math.round(value));
    return (Math.round(value * 10) / 10).toFixed(1);
  }
  return String(Math.round(value));
}

export function formatWithUnit(metricKey, value) {
  const m = METRICS[metricKey];
  return `${formatValue(metricKey, value)} ${m ? m.unit : ''}`.trim();
}
