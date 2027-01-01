#!/usr/bin/env node
// 와이파이 지도를 집 안 컴퓨터에서 띄우는 작은 서버.
//
//   node tools/local-server.mjs [포트]
//
// 이 서버로 페이지를 열면 측정 대상이 인터넷 서버가 아니라 이 컴퓨터가 된다.
// 공유기에 유선으로 연결된 컴퓨터에서 띄우면 인터넷 회선의 영향 없이
// 와이파이 구간의 속도만 잴 수 있다. 외부 패키지는 쓰지 않는다.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIRS = new Set(['css', 'src', 'docs']);
const MAX_DOWN_BYTES = 100_000_000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function measureHeaders(extra = {}) {
  return {
    'x-wifi-map-server': '1',
    'cache-control': 'no-store',
    'timing-allow-origin': '*',
    'access-control-allow-origin': '*',
    'access-control-expose-headers': 'x-wifi-map-server',
    ...extra,
  };
}

/** 요청 경로를 공개 파일 경로로 바꾼다. 공개 대상이 아니면 null. */
export function resolvePublicFile(urlPath, root = ROOT) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded === '/' || decoded === '') decoded = '/index.html';
  const segments = decoded.split('/').filter(Boolean);
  if (!segments.length || segments.some((s) => s === '..' || s.startsWith('.'))) return null;
  const isRootFile = segments.length === 1 && (segments[0] === 'index.html' || segments[0] === 'favicon.ico');
  if (!isRootFile && !PUBLIC_DIRS.has(segments[0])) return null;
  const file = path.resolve(root, ...segments);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  return file;
}

/**
 * @param {{testHooks?:boolean, root?:string}} [options]
 *   testHooks를 켜면 /__test/throttle 로 속도와 지연을 인위적으로 바꿀 수 있다(자동 테스트용).
 */
export function createServer(options = {}) {
  const root = options.root ?? ROOT;
  const state = { mbps: 0, delayMs: 0 };

  async function sendDown(req, res, url) {
    const requested = Number(url.searchParams.get('bytes'));
    const bytes = Number.isFinite(requested) ? Math.min(MAX_DOWN_BYTES, Math.max(0, Math.floor(requested))) : 0;
    if (state.delayMs > 0) await sleep(state.delayMs);
    res.writeHead(200, measureHeaders({ 'content-type': 'application/octet-stream', 'content-length': String(bytes) }));
    if (req.method === 'HEAD' || bytes === 0) {
      res.end();
      return;
    }
    const chunkSize = state.mbps > 0 ? 16 * 1024 : 64 * 1024;
    const chunk = Buffer.alloc(chunkSize, 0x77);
    let sent = 0;
    let aborted = false;
    res.on('close', () => {
      aborted = true;
    });
    const started = Date.now();
    while (sent < bytes && !aborted) {
      const size = Math.min(chunkSize, bytes - sent);
      const ok = res.write(size === chunkSize ? chunk : chunk.subarray(0, size));
      sent += size;
      if (state.mbps > 0) {
        // 지금까지 보낸 양이 목표 속도를 넘지 않도록 쉰다.
        const due = (sent * 8) / (state.mbps * 1000); // ms
        const wait = due - (Date.now() - started);
        if (wait > 1) await sleep(wait);
      }
      if (!ok && !aborted) await new Promise((resolve) => res.once('drain', resolve));
    }
    res.end();
  }

  function sendUp(req, res) {
    let received = 0;
    req.on('data', (chunk) => {
      received += chunk.length;
    });
    req.on('end', () => {
      res.writeHead(200, measureHeaders({ 'content-type': 'text/plain; charset=utf-8' }));
      res.end(String(received));
    });
  }

  function sendStatic(req, res, url) {
    const file = resolvePublicFile(url.pathname, root);
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': String(stat.size),
        'cache-control': 'no-cache',
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(file).pipe(res);
    });
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, measureHeaders({ 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type' }));
      res.end();
      return;
    }
    if (url.pathname === '/__down') {
      sendDown(req, res, url).catch(() => res.destroy());
      return;
    }
    if (url.pathname === '/__up' && req.method === 'POST') {
      sendUp(req, res);
      return;
    }
    if (options.testHooks && url.pathname === '/__test/throttle') {
      state.mbps = Math.max(0, Number(url.searchParams.get('mbps')) || 0);
      state.delayMs = Math.max(0, Number(url.searchParams.get('delay')) || 0);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(state));
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Method not allowed');
      return;
    }
    sendStatic(req, res, url);
  });

  server.throttle = state;
  return server;
}

function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) found.push(item.address);
    }
  }
  return found;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || process.argv[2] || 8080);
  const server = createServer({ testHooks: process.env.WIFI_MAP_TEST_HOOKS === '1' });
  server.listen(port, '0.0.0.0', () => {
    console.log('와이파이 지도 서버를 시작했습니다.');
    console.log(`  이 컴퓨터에서:  http://localhost:${port}`);
    for (const address of lanAddresses()) {
      console.log(`  폰에서 열 주소: http://${address}:${port}`);
    }
    console.log('폰과 이 컴퓨터가 같은 공유기에 연결되어 있어야 합니다. 끝내려면 Ctrl+C 를 누르세요.');
  });
}
