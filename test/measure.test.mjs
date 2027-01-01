import test from 'node:test';
import assert from 'node:assert/strict';
import {
  medianOf, jitterOf, throughputFromSamples, detectBackend, runMeasurement, isPrivateHost,
  MeasureError, CLOUDFLARE_BASE, LOCAL_HEADER,
} from '../src/measure.js';

test('중앙값과 지터', () => {
  assert.equal(medianOf([30, 10, 20]), 20);
  assert.equal(medianOf([10, 20, 30, 40]), 25);
  assert.equal(jitterOf([10, 14, 11]), 3.5);
  assert.equal(jitterOf([10]), 0);
});

test('일정한 속도로 받은 기록에서 그 속도가 나온다', () => {
  // 50 Mbps = 6250 바이트/ms
  const samples = [{ t: 0, bytes: 0 }];
  for (let t = 100; t <= 3000; t += 100) samples.push({ t, bytes: (t - 50) * 6250 });
  assert.ok(Math.abs(throughputFromSamples(samples) - 50) < 0.01);
});

test('초반에 속도가 올라가는 구간은 계산에서 뺀다', () => {
  // 처음 400 ms는 10 Mbps, 그 뒤로는 100 Mbps
  const samples = [{ t: 0, bytes: 0 }];
  let bytes = 0;
  for (let t = 50; t <= 3000; t += 50) {
    bytes += (t <= 400 ? 10 : 100) * 125 * 50;
    samples.push({ t, bytes });
  }
  const mbps = throughputFromSamples(samples);
  assert.ok(mbps > 97 && mbps <= 100.01, `got ${mbps}`);
});

test('기록이 너무 적으면 전체 평균으로 대신한다', () => {
  const mbps = throughputFromSamples([{ t: 0, bytes: 0 }, { t: 100, bytes: 1_250_000 }]);
  assert.ok(Math.abs(mbps - 100) < 1e-9);
  assert.equal(throughputFromSamples([{ t: 0, bytes: 0 }]), 0);
});

function response({ status = 200, headers = {}, chunks = [] } = {}) {
  let i = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    arrayBuffer: async () => new ArrayBuffer(0),
    body: {
      getReader: () => ({
        read: async () => (i < chunks.length ? { done: false, value: chunks[i++]() } : { done: true, value: undefined }),
        cancel: async () => {},
      }),
    },
  };
}

test('같은 주소에 집 안 서버가 있으면 그것을 고른다', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return response({ headers: { [LOCAL_HEADER]: '1' } });
  };
  const backend = await detectBackend({ fetchImpl, origin: 'http://192.168.0.7:8080' });
  assert.deepEqual(backend, { kind: 'local', base: 'http://192.168.0.7:8080' });
  assert.ok(calls[0].startsWith('http://192.168.0.7:8080/__down?bytes=0'));
});

test('집 안 주소를 알아본다', () => {
  for (const host of ['localhost', '127.0.0.1', '192.168.0.7', '10.0.0.3', '172.16.5.5', '172.31.0.1', '169.254.1.1', 'mypc.local', '[::1]']) {
    assert.equal(isPrivateHost(host), true, host);
  }
  for (const host of ['example.github.io', '8.8.8.8', '172.32.0.1', '192.169.0.1', '11.0.0.1', '', 'localhost.example.com']) {
    assert.equal(isPrivateHost(host), false, host);
  }
});

test('집 안 서버가 없으면 인터넷 서버를 고른다', async () => {
  const noHeader = await detectBackend({ fetchImpl: async () => response(), origin: 'http://192.168.0.7:8080' });
  assert.deepEqual(noHeader, { kind: 'internet', base: CLOUDFLARE_BASE });
  const notFound = await detectBackend({ fetchImpl: async () => response({ status: 404 }), origin: 'http://localhost:3000' });
  assert.equal(notFound.kind, 'internet');
  // 공개 주소에서는 확인 요청 자체를 보내지 않는다.
  let probed = false;
  const publicSite = await detectBackend({
    fetchImpl: async () => { probed = true; return response({ headers: { [LOCAL_HEADER]: '1' } }); },
    origin: 'https://example.github.io',
  });
  assert.equal(publicSite.kind, 'internet');
  assert.equal(probed, false);
  const failing = await detectBackend({ fetchImpl: async () => { throw new TypeError('failed'); }, origin: 'http://localhost:1' });
  assert.equal(failing.kind, 'internet');
  let called = false;
  const fileOrigin = await detectBackend({ fetchImpl: async () => { called = true; return response(); }, origin: 'null' });
  assert.equal(fileOrigin.kind, 'internet');
  assert.equal(called, false);
});

test('가짜 시계로 지연과 속도를 정확히 계산한다', async () => {
  let clock = 0;
  const now = () => clock;
  const CHUNK = 250_000; // 40 ms마다 250 kB → 50 Mbps
  const fetchImpl = async (url) => {
    if (url.includes('bytes=0')) {
      clock += 20; // 지연 20 ms
      return response();
    }
    const chunks = Array.from({ length: 400 }, () => () => {
      clock += 40;
      return new Uint8Array(CHUNK);
    });
    return response({ chunks });
  };
  const progress = [];
  const result = await runMeasurement({
    backend: { kind: 'internet', base: 'https://speed.test' },
    fetchImpl,
    now,
    onProgress: (p) => progress.push(p),
    limits: { pings: 5, maxBytes: 30_000_000, maxMs: 2000 },
  });
  assert.equal(result.latency, 20);
  assert.equal(result.jitter, 0);
  assert.ok(Math.abs(result.down - 50) < 0.5, `down ${result.down}`);
  assert.equal(result.backend, 'internet');
  assert.ok(result.bytes >= 12_000_000 && result.bytes <= 13_000_000);
  assert.ok(progress.some((p) => p.phase === 'latency'));
  const dl = progress.filter((p) => p.phase === 'download');
  assert.ok(dl.length > 3);
  assert.ok(dl.every((p) => p.progress >= 0 && p.progress <= 1));
  assert.ok(Math.abs(dl[dl.length - 1].mbps - 50) < 1);
});

test('빠른 연결에서는 내려받는 양의 상한에서 멈춘다', async () => {
  let clock = 0;
  const requested = [];
  const fetchImpl = async (url) => {
    if (url.includes('bytes=0')) {
      clock += 5;
      return response();
    }
    const want = Number(new URL(url).searchParams.get('bytes'));
    requested.push(want);
    const chunks = Array.from({ length: Math.ceil(want / 1_000_000) }, () => () => {
      clock += 10; // 800 Mbps
      return new Uint8Array(1_000_000);
    });
    return response({ chunks });
  };
  const result = await runMeasurement({
    backend: { kind: 'local', base: 'http://host' },
    fetchImpl,
    now: () => clock,
    limits: { pings: 3, maxBytes: 30_000_000, maxMs: 5000 },
  });
  assert.equal(result.bytes, 30_000_000);
  assert.deepEqual(requested, [25_000_000, 5_000_000]);
  assert.ok(Math.abs(result.down - 800) < 8, `down ${result.down}`);
  assert.equal(result.backend, 'local');
});

test('서버가 요청이 많다고 하면 그 사유를 알려 준다', async () => {
  await assert.rejects(
    runMeasurement({ backend: { kind: 'internet', base: 'https://x' }, fetchImpl: async () => response({ status: 429 }), now: () => 0 }),
    (err) => err instanceof MeasureError && err.code === 'rate-limited',
  );
  await assert.rejects(
    runMeasurement({ backend: { kind: 'internet', base: 'https://x' }, fetchImpl: async () => response({ status: 503 }), now: () => 0 }),
    (err) => err instanceof MeasureError && err.code === 'http' && /503/.test(err.message),
  );
});

test('연결이 안 되면 network, 취소하면 cancelled', async () => {
  await assert.rejects(
    runMeasurement({ backend: { kind: 'internet', base: 'https://x' }, fetchImpl: async () => { throw new TypeError('Failed to fetch'); }, now: () => 0 }),
    (err) => err instanceof MeasureError && err.code === 'network',
  );
  const controller = new AbortController();
  const fetchImpl = async () => {
    controller.abort();
    throw new DOMException('aborted', 'AbortError');
  };
  await assert.rejects(
    runMeasurement({ backend: { kind: 'internet', base: 'https://x' }, fetchImpl, signal: controller.signal, now: () => 0 }),
    (err) => err instanceof MeasureError && err.code === 'cancelled',
  );
});

test('다운로드 도중 연결이 끊기면 실패로 알린다', async () => {
  let clock = 0;
  const fetchImpl = async (url) => {
    if (url.includes('bytes=0')) {
      clock += 10;
      return response();
    }
    throw new TypeError('network changed');
  };
  await assert.rejects(
    runMeasurement({ backend: { kind: 'internet', base: 'https://x' }, fetchImpl, now: () => clock, limits: { pings: 2 } }),
    (err) => err instanceof MeasureError && err.code === 'network',
  );
});
