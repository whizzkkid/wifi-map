// 속도 측정 엔진. 브라우저는 와이파이 신호 세기를 읽을 수 없으므로
// 실제로 데이터를 주고받아 지연 시간과 다운로드 속도를 잰다.
//
// 측정 대상은 두 가지다.
//  - 'internet': Cloudflare의 공개 속도 측정 서버. 링크만 열면 된다.
//  - 'local'   : tools/local-server.mjs 를 띄운 집 안 컴퓨터. 와이파이 구간만 잰다.

export const CLOUDFLARE_BASE = 'https://speed.cloudflare.com';
export const LOCAL_HEADER = 'x-wifi-map-server';

export const DEFAULT_LIMITS = {
  pings: 8, // 지연 측정 횟수(첫 요청은 연결 준비용이라 따로 버린다)
  maxBytes: 30_000_000, // 한 번 측정에 내려받는 최대 크기
  maxMs: 3500, // 다운로드 측정 최대 시간
};

const REQUEST_BYTES = 25_000_000;

export class MeasureError extends Error {
  /** @param {'network'|'rate-limited'|'http'|'cancelled'} code */
  constructor(code, message) {
    super(message);
    this.name = 'MeasureError';
    this.code = code;
  }
}

function defaultNow() {
  return performance.now();
}

function nonce() {
  return Math.random().toString(36).slice(2, 10);
}

export function medianOf(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 연속한 측정값 사이 차이의 평균. 지연이 얼마나 들쭉날쭉한지 나타낸다. */
export function jitterOf(values) {
  if (values.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < values.length; i++) sum += Math.abs(values[i] - values[i - 1]);
  return sum / (values.length - 1);
}

/**
 * (시간, 누적 바이트) 기록에서 속도(Mbps)를 구한다.
 * 전송 초반은 속도가 올라가는 구간이라 앞부분을 잘라 낸다.
 * @param {{t:number, bytes:number}[]} samples t는 ms
 */
export function throughputFromSamples(samples) {
  const data = samples.filter((s) => s.bytes > 0);
  if (!data.length) return 0;
  const last = data[data.length - 1];
  const first = data[0];
  const span = last.t - first.t;
  if (data.length < 4 || span < 200) {
    // 기록이 너무 적으면 요청 시작부터의 평균으로 대신한다.
    const origin = samples[0];
    const elapsed = last.t - origin.t;
    return elapsed > 0 ? ((last.bytes - origin.bytes) * 8) / elapsed / 1000 : 0;
  }
  const cut = first.t + Math.min(400, span * 0.25);
  let base = first;
  for (const s of data) {
    if (s.t >= cut) {
      base = s;
      break;
    }
  }
  const elapsed = last.t - base.t;
  if (!(elapsed > 0)) return 0;
  return ((last.bytes - base.bytes) * 8) / elapsed / 1000;
}

/** 집 안에서만 닿는 주소인지(localhost, 사설 IP, .local). */
export function isPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

/**
 * 집 안 주소로 열었고 그 주소에서 측정 서버(tools/local-server.mjs)가 돌고 있으면 그것을,
 * 아니면 인터넷 서버를 쓴다. 공개 주소에서는 확인 요청을 보내지 않는다.
 */
export async function detectBackend({ fetchImpl = fetch, origin } = {}) {
  const here = origin ?? (typeof location !== 'undefined' ? location.origin : '');
  let privateHost = false;
  try {
    privateHost = isPrivateHost(new URL(here).hostname);
  } catch {
    privateHost = false;
  }
  if (privateHost && /^https?:/.test(here)) {
    try {
      const res = await fetchImpl(`${here}/__down?bytes=0&probe=${nonce()}`, { cache: 'no-store' });
      if (res.ok && res.headers.get(LOCAL_HEADER)) return { kind: 'local', base: here };
    } catch {
      // 로컬 서버가 없으면 인터넷 서버로 넘어간다.
    }
  }
  return { kind: 'internet', base: CLOUDFLARE_BASE };
}

function resourceTtfb(url) {
  if (typeof performance === 'undefined' || typeof performance.getEntriesByName !== 'function') return null;
  const entries = performance.getEntriesByName(url);
  const entry = entries[entries.length - 1];
  if (!entry || !(entry.requestStart > 0) || !(entry.responseStart > 0)) return null;
  const value = entry.responseStart - entry.requestStart;
  return value > 0 ? value : null;
}

function toMeasureError(err, signal) {
  if (err instanceof MeasureError) return err;
  if (signal?.aborted) return new MeasureError('cancelled', '측정을 취소했습니다.');
  return new MeasureError('network', '측정 서버에 연결하지 못했습니다.');
}

function checkResponse(res) {
  if (res.ok) return;
  if (res.status === 429) {
    throw new MeasureError('rate-limited', '측정 서버가 요청이 너무 많다고 응답했습니다. 잠시 뒤에 다시 시도하세요.');
  }
  throw new MeasureError('http', `측정 서버가 오류를 돌려주었습니다(${res.status}).`);
}

async function measureLatency({ fetchImpl, base, pings, signal, onProgress, now }) {
  const values = [];
  if (typeof performance !== 'undefined' && typeof performance.clearResourceTimings === 'function') {
    performance.clearResourceTimings();
  }
  for (let i = 0; i <= pings; i++) {
    const url = `${base}/__down?bytes=0&r=${nonce()}`;
    const started = now();
    let res;
    try {
      res = await fetchImpl(url, { cache: 'no-store', signal });
      checkResponse(res);
      const headersAt = now();
      await res.arrayBuffer();
      const precise = resourceTtfb(url);
      if (i > 0) values.push(precise ?? headersAt - started);
    } catch (err) {
      throw toMeasureError(err, signal);
    }
    onProgress?.({ phase: 'latency', progress: i / pings });
  }
  return { latency: medianOf(values), jitter: jitterOf(values), samples: values };
}

async function measureDownload({ fetchImpl, base, maxBytes, maxMs, signal, onProgress, now }) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) throw new MeasureError('cancelled', '측정을 취소했습니다.');
    signal.addEventListener('abort', onAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, maxMs + 250);

  const started = now();
  const samples = [{ t: 0, bytes: 0 }];
  let total = 0;
  let lastReport = 0;

  const record = () => {
    const t = now() - started;
    samples.push({ t, bytes: total });
    if (onProgress && t - lastReport >= 150) {
      lastReport = t;
      const recent = samples.filter((s) => s.t >= t - 600);
      const from = recent[0];
      const dt = t - from.t;
      const mbps = dt > 0 ? ((total - from.bytes) * 8) / dt / 1000 : 0;
      onProgress({ phase: 'download', progress: Math.min(1, Math.max(t / maxMs, total / maxBytes)), mbps });
    }
  };

  try {
    while (total < maxBytes && now() - started < maxMs) {
      const want = Math.min(maxBytes - total, REQUEST_BYTES);
      const res = await fetchImpl(`${base}/__down?bytes=${want}&r=${nonce()}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      checkResponse(res);
      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (!reader) {
        const buffer = await res.arrayBuffer();
        total += buffer.byteLength;
        record();
        continue;
      }
      let stop = false;
      while (!stop) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        record();
        if (now() - started >= maxMs || total >= maxBytes) {
          stop = true;
          reader.cancel().catch(() => {});
        }
      }
      if (stop) break;
    }
  } catch (err) {
    const stoppedByTimer = timedOut && !signal?.aborted;
    if (!(stoppedByTimer && total > 0)) {
      throw stoppedByTimer
        ? new MeasureError('network', '측정 서버의 응답이 너무 느립니다.')
        : toMeasureError(err, signal);
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    controller.abort();
  }

  if (total === 0) throw new MeasureError('network', '데이터를 받지 못했습니다.');
  return { mbps: throughputFromSamples(samples), bytes: total, ms: now() - started };
}

/**
 * 지연 시간과 다운로드 속도를 차례로 잰다.
 * @returns {Promise<{down:number, latency:number, jitter:number, bytes:number, backend:string}>}
 */
export async function runMeasurement({
  backend,
  fetchImpl = fetch,
  signal,
  onProgress,
  limits = DEFAULT_LIMITS,
  now = defaultNow,
} = {}) {
  const settings = { ...DEFAULT_LIMITS, ...limits };
  const base = backend.base;
  const lat = await measureLatency({ fetchImpl, base, pings: settings.pings, signal, onProgress, now });
  const dl = await measureDownload({
    fetchImpl,
    base,
    maxBytes: settings.maxBytes,
    maxMs: settings.maxMs,
    signal,
    onProgress,
    now,
  });
  return {
    down: dl.mbps,
    latency: lat.latency,
    jitter: lat.jitter,
    bytes: dl.bytes,
    backend: backend.kind,
  };
}
