import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer, resolvePublicFile } from '../tools/local-server.mjs';
import { detectBackend, runMeasurement, LOCAL_HEADER } from '../src/measure.js';

const ROOT = path.resolve(import.meta.dirname, '..');

test('공개 폴더 밖의 파일은 내주지 않는다', () => {
  assert.equal(resolvePublicFile('/', ROOT), path.join(ROOT, 'index.html'));
  assert.equal(resolvePublicFile('/src/app.js', ROOT), path.join(ROOT, 'src', 'app.js'));
  assert.equal(resolvePublicFile('/css/style.css', ROOT), path.join(ROOT, 'css', 'style.css'));
  for (const bad of [
    '/package.json', '/README.md', '/.git/config', '/src/../package.json', '/src/%2e%2e/package.json',
    '/..%2f..%2fetc/passwd', '/tools/local-server.mjs', '/test/gp.test.mjs', '/src/.hidden', '/%E0%A4%A',
  ]) {
    assert.equal(resolvePublicFile(bad, ROOT), null, bad);
  }
});

async function withServer(fn) {
  const server = createServer({ testHooks: true });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, server);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('요청한 크기만큼 정확히 보낸다', async () => {
  await withServer(async (base) => {
    for (const bytes of [0, 1, 70_000, 1_000_003]) {
      const res = await fetch(`${base}/__down?bytes=${bytes}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get(LOCAL_HEADER), '1');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal((await res.arrayBuffer()).byteLength, bytes);
    }
    const weird = await fetch(`${base}/__down?bytes=abc`);
    assert.equal((await weird.arrayBuffer()).byteLength, 0);
    const negative = await fetch(`${base}/__down?bytes=-5`);
    assert.equal((await negative.arrayBuffer()).byteLength, 0);
  });
});

test('너무 큰 요청은 상한으로 줄인다', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/__down?bytes=99999999999`, { method: 'HEAD' });
    assert.equal(res.headers.get('content-length'), '100000000');
  });
});

test('올린 크기를 돌려준다', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/__up`, { method: 'POST', body: new Uint8Array(12345) });
    assert.equal(await res.text(), '12345');
  });
});

test('페이지 파일은 내주고 그 밖의 경로는 404', async () => {
  await withServer(async (base) => {
    const ok = await fetch(`${base}/src/gp.js`);
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('content-type'), /javascript/);
    assert.equal((await fetch(`${base}/package.json`)).status, 404);
    assert.equal((await fetch(`${base}/src/nope.js`)).status, 404);
    assert.equal((await fetch(`${base}/src/gp.js`, { method: 'DELETE' })).status, 405);
  });
});

test('테스트용 속도 조절은 켰을 때만 있다', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/__test/throttle?mbps=1`);
    assert.equal(res.status, 404);
    assert.equal(server.throttle.mbps, 0);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('집 안 서버를 알아보고, 조절한 속도와 지연을 실제로 잰다', async () => {
  await withServer(async (base) => {
    const backend = await detectBackend({ origin: base });
    assert.deepEqual(backend, { kind: 'local', base });
    for (const [mbps, delay] of [[20, 30], [60, 0]]) {
      await fetch(`${base}/__test/throttle?mbps=${mbps}&delay=${delay}`);
      const result = await runMeasurement({ backend, limits: { pings: 5, maxBytes: 30_000_000, maxMs: 2000 } });
      assert.ok(Math.abs(result.down - mbps) / mbps < 0.15, `${mbps} Mbps로 맞췄는데 ${result.down.toFixed(1)}로 측정`);
      assert.ok(result.latency >= delay && result.latency < delay + 40, `지연 ${delay} ms인데 ${result.latency.toFixed(1)}`);
      assert.equal(result.backend, 'local');
    }
  });
});

test('측정 도중 취소할 수 있다', async () => {
  await withServer(async (base) => {
    await fetch(`${base}/__test/throttle?mbps=5`);
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 400);
    await assert.rejects(
      runMeasurement({ backend: { kind: 'local', base }, signal: controller.signal, limits: { pings: 2, maxMs: 5000 } }),
      (err) => err.code === 'cancelled',
    );
    assert.ok(Date.now() - started < 1500);
  });
});
