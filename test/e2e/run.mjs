// 실제 브라우저(Chromium)에서 화면 동작을 처음부터 끝까지 확인한다.
//   npm run test:e2e
// Playwright가 설치된 환경이 필요하다. 집 안 서버(tools/local-server.mjs)를 속도 조절 모드로 띄워
// 정해 둔 속도가 화면에 그대로 측정되는지 본다. SHOTS_DIR 를 주면 그 폴더에 화면 그림을 남긴다.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createServer } from '../../tools/local-server.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const SHOTS = process.env.SHOTS_DIR || '';
const STORAGE_KEY = 'wifi-map:v1';

let passed = 0;
const failures = [];
function check(condition, label, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✔ ${label}`);
  } else {
    failures.push(label);
    console.log(`  ✖ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}
const near = (value, target, tolerance) => Math.abs(value - target) / target <= tolerance;

// ───── 도우미 ─────

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

/** 흰 바탕에 방 모양 선을 그은 간단한 평면도 PNG. */
function floorPlanPng(width = 400, height = 300) {
  const raw = Buffer.alloc((width * 3 + 1) * height, 255);
  const dark = (x, y) => {
    const o = y * (width * 3 + 1) + 1 + x * 3;
    raw[o] = raw[o + 1] = raw[o + 2] = 40;
  };
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  for (let x = 20; x < width - 20; x++) for (const y of [20, 21, height - 21, height - 20, 150, 151]) dark(x, y);
  for (let y = 20; y < height - 20; y++) for (const x of [20, 21, width - 21, width - 20, 220, 221]) dark(x, y);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const getProject = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), STORAGE_KEY);
const visible = (page, selector) => page.locator(selector).isVisible();
const text = (page, selector) => page.locator(selector).innerText();

async function shot(page, name, options = {}) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true, ...options });
}

async function editorClient(page, x, y) {
  return page.evaluate(async ([px, py]) => {
    const { EDIT_AREA } = await import('/src/plan.js');
    const canvas = document.getElementById('editor-canvas');
    // 버튼을 누르느라 화면이 내려가 있으면 그리는 영역이 다 보이도록 되돌린다
    if (canvas.getBoundingClientRect().top < 0) window.scrollTo(0, 0);
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / EDIT_AREA.w;
    return [rect.left + px * scale, rect.top + py * scale];
  }, [x, y]);
}

async function mouseDrag(page, from, to) {
  const [x0, y0] = await editorClient(page, ...from);
  const [x1, y1] = await editorClient(page, ...to);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
}

async function touchDrag(page, client, from, to) {
  const [x0, y0] = await editorClient(page, ...from);
  const [x1, y1] = await editorClient(page, ...to);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= 8; i++) {
    const f = i / 8;
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f }] });
  }
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

/** 평면 좌표의 화면 위치. 다른 요소에 가려져 있으면 보이는 곳으로 스크롤한 뒤 다시 잰다. */
async function mapClient(page, x, y) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await page.evaluate(async ([px, py, key]) => {
      const { planView } = await import('/src/plan.js');
      const { fitTransform } = await import('/src/render.js');
      const project = JSON.parse(localStorage.getItem(key));
      const view = planView(project.plan, { extra: [...project.points, project.router] });
      const canvas = document.getElementById('map-canvas');
      const rect = canvas.getBoundingClientRect();
      const [sx, sy] = fitTransform(view, rect.width, rect.height).toScreen(px, py);
      const cx = rect.left + sx;
      const cy = rect.top + sy;
      return { cx, cy, reachable: document.elementFromPoint(cx, cy) === canvas };
    }, [x, y, STORAGE_KEY]);
    if (result.reachable) return [result.cx, result.cy];
    await page.evaluate((cy) => window.scrollBy(0, cy - 220), result.cy);
    await page.waitForTimeout(150);
  }
  throw new Error(`지도 위치 (${x}, ${y})를 누를 수 없습니다`);
}

async function tapMap(page, x, y) {
  await page.waitForTimeout(350); // 부드러운 스크롤이 끝나기를 기다린다
  const [cx, cy] = await mapClient(page, x, y);
  await page.touchscreen.tap(cx, cy);
}

async function throttle(base, mbps, delay = 0) {
  await fetch(`${base}/__test/throttle?mbps=${mbps}&delay=${delay}`);
}

async function measureAt(page, x, y) {
  await tapMap(page, x, y);
  await page.waitForSelector('#panel-pending:not([hidden])');
  const label = await page.inputValue('#pending-label');
  await page.tap('#btn-pending-start');
  await page.waitForSelector('#panel-run:not([hidden])');
  await page.waitForSelector('#panel-selected:not([hidden])', { timeout: 20_000 });
  return label;
}

// ───── 시나리오 ─────

async function drawAndMeasure(browser, base) {
  console.log('\n[직접 그리기 → 측정 → 지도]');
  const context = await browser.newContext({
    viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'ko-KR', acceptDownloads: true,
  });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  const cdp = await context.newCDPSession(page);

  await page.goto(base);
  await page.waitForSelector('#screen-start:not([hidden])');
  await shot(page, '01-start');
  await page.tap('#btn-draw');
  await page.waitForSelector('#screen-editor:not([hidden])');
  check(await page.isDisabled('#btn-editor-done'), '방이 없으면 완료 버튼이 꺼져 있다');
  check(await visible(page, '#btn-editor-back'), '빈 평면에서는 처음으로 돌아갈 수 있다');
  await shot(page, '02-editor-empty');

  await touchDrag(page, cdp, [1, 1], [6, 5]);
  await page.locator('#room-chips .chip', { hasText: '서재' }).tap();
  check((await getProject(page)).plan.rooms[0]?.name === '서재', '빠르게 끌어 그린 직후에 누른 버튼도 바로 먹는다');
  await page.locator('#room-chips .chip', { hasText: '거실' }).tap();
  let project = await getProject(page);
  check(project.plan.rooms.length === 1, '손가락으로 끌어 방을 그린다', JSON.stringify(project.plan.rooms));
  const first = project.plan.rooms[0];
  check(first && first.x === 1 && first.y === 1 && first.w === 5 && first.h === 4, '그린 방이 0.5 m 격자에 맞는다', JSON.stringify(first));
  check(first?.name === '거실', '첫 방의 이름은 거실');
  check((await text(page, '#room-size')).includes('5 × 4 m'), '고른 방의 크기를 보여 준다');

  // 방금 그린 방의 모서리 바로 바깥에서 시작하면 그 방의 크기 조절이 아니라 옆방 그리기가 된다
  await mouseDrag(page, [6.15, 1.1], [11, 5]);
  project = await getProject(page);
  check(project.plan.rooms.length === 2 && project.plan.rooms[1].name === '안방', '두 번째 방을 그린다');

  await page.locator('#room-chips .chip', { hasText: '주방' }).tap();
  project = await getProject(page);
  check(project.plan.rooms[1].name === '주방', '이름 버튼으로 방 이름을 바꾼다');

  await mouseDrag(page, [8.5, 3], [8.5, 4]);
  project = await getProject(page);
  check(project.plan.rooms[1].y === 2 && project.plan.rooms[1].x === 6, '방을 끌어 옮긴다', JSON.stringify(project.plan.rooms[1]));

  await mouseDrag(page, [10.7, 5.7], [9.7, 6.7]);
  project = await getProject(page);
  const resized = project.plan.rooms[1];
  check(resized.w === 4 && resized.h === 5 && resized.x === 6 && resized.y === 2, '모서리를 끌어 크기를 바꾼다', JSON.stringify(resized));

  await page.tap('#btn-add-room');
  project = await getProject(page);
  check(project.plan.rooms.length === 3, '버튼으로 방을 추가한다');
  await page.fill('#room-name', '창고');
  project = await getProject(page);
  check(project.plan.rooms[2].name === '창고', '방 이름을 직접 적는다');
  await page.tap('#btn-delete-room');
  project = await getProject(page);
  check(project.plan.rooms.length === 2, '방을 지운다');

  // 아주 작게 끌면 방이 생기지 않는다
  await mouseDrag(page, [2, 10], [2.2, 10.2]);
  project = await getProject(page);
  check(project.plan.rooms.length === 2, '너무 작게 끌면 방이 생기지 않는다');
  await shot(page, '03-editor-rooms');

  await page.tap('#btn-editor-done');
  await page.waitForSelector('#screen-map:not([hidden])');
  check((await text(page, '#summary-headline')).includes('아직 측정한 곳이 없습니다'), '처음에는 측정이 없다고 알려 준다');
  check(!(await visible(page, '#legend')), '측정 전에는 범례가 없다');
  check(!(await visible(page, '#panel')), '측정 전에는 패널이 없다');
  check((await page.locator('#about-backend').textContent()).includes('집 안 컴퓨터'), '집 안 서버로 열면 그 서버를 상대로 잰다고 알려 준다');

  // 방 밖을 누르면 측정 위치로 삼지 않는다
  await tapMap(page, 3, 6.3);
  check(!(await visible(page, '#panel-pending')), '방 밖을 누르면 위치가 잡히지 않는다');
  check((await text(page, '#toast-text')).includes('방 안쪽'), '방 안쪽을 누르라고 알려 준다');

  await throttle(base, 80, 5);
  const label1 = await measureAt(page, 2.5, 2.5);
  project = await getProject(page);
  check(label1 === '거실', '위치 이름에 방 이름이 미리 들어간다');
  check(project.points.length === 1, '첫 측정이 저장된다');
  check(near(project.points[0].down, 80, 0.2), '80 Mbps로 맞춘 속도가 비슷하게 측정된다', `${project.points[0].down.toFixed(1)} Mbps`);
  check(project.points[0].latency >= 5 && project.points[0].latency < 60, '지연 시간이 측정된다', `${project.points[0].latency} ms`);
  check(project.points[0].backend === 'local', '측정 상대가 기록된다');
  check((await text(page, '#selected-down')).includes('Mbps'), '측정 결과를 바로 보여 준다');
  await shot(page, '04-first-point');

  await throttle(base, 8, 40);
  await measureAt(page, 8, 4.5);
  project = await getProject(page);
  check(near(project.points[1].down, 8, 0.2), '8 Mbps로 맞춘 속도가 비슷하게 측정된다', `${project.points[1].down.toFixed(1)} Mbps`);
  check(project.points[1].latency >= 40, '늘린 지연 시간이 반영된다', `${project.points[1].latency} ms`);
  check(project.points[1].label === '주방', '두 번째 위치의 이름은 주방');
  check(!(await visible(page, '#legend')), '두 곳만 재면 아직 색 지도를 그리지 않는다');
  check((await text(page, '#map-hint')).includes('세 곳 이상'), '세 곳 이상 재라고 안내한다');

  await throttle(base, 60, 5);
  const label3 = await measureAt(page, 5, 4);
  project = await getProject(page);
  check(label3 === '거실 2', '같은 방의 두 번째 위치에는 번호가 붙는다');
  check(project.points.length === 3, '세 번째 측정이 저장된다');
  check(await visible(page, '#legend'), '세 곳을 재면 색 지도와 범례가 나온다');
  check((await text(page, '#summary-headline')) === '주방 쪽이 느립니다', '느린 곳을 짚어 준다', await text(page, '#summary-headline'));
  check((await text(page, '#summary-detail')).includes('주방은 거실의'), '조사가 이름에 맞게 붙는다', await text(page, '#summary-detail'));
  check((await page.locator('#results-body tr').count()) === 3, '기록 표에 세 줄이 있다');
  check((await text(page, '#results-body')).includes('가장 느림'), '표에 가장 느린 곳이 표시된다');

  const painted = await page.evaluate(() => {
    const canvas = document.getElementById('map-canvas');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > data[i + 2] + 40) red += 1;
      if (data[i + 2] > data[i] + 40) blue += 1;
    }
    return { red, blue, total: data.length / 4 };
  });
  check(painted.red > painted.total * 0.02 && painted.blue > painted.total * 0.02, '지도에 느린 쪽과 빠른 쪽 색이 모두 칠해진다', JSON.stringify(painted));

  // 공유기 위치
  await page.tap('#btn-selected-close');
  await page.tap('#btn-router');
  check((await text(page, '#map-hint')).includes('공유기'), '공유기 위치를 누르라고 안내한다');
  await tapMap(page, 1.5, 1.5);
  project = await getProject(page);
  check(project.router && Math.abs(project.router.x - 1.5) < 0.2 && Math.abs(project.router.y - 1.5) < 0.2, '누른 곳에 공유기가 표시된다', JSON.stringify(project.router));
  check((await text(page, '#btn-router')).includes('옮기기'), '공유기 버튼 문구가 바뀐다');
  check(!(await text(page, '#summary-advice')).includes('공유기 위치를 표시'), '공유기를 표시하면 표시하라는 안내가 빠진다');
  await shot(page, '05-map');

  // 지연 시간 지도
  await page.locator('#metric-toggle button[data-metric="latency"]').tap();
  check((await text(page, '#legend-unit')).includes('ms'), '지연 시간으로 바꾸면 범례 단위가 바뀐다');
  await shot(page, '06-latency');
  await page.locator('#metric-toggle button[data-metric="down"]').tap();

  // 측정한 점을 누르면 그 값을 본다
  await tapMap(page, 8, 4.5);
  check(await visible(page, '#panel-selected'), '측정한 점을 누르면 상세가 열린다');
  check((await page.inputValue('#selected-label')) === '주방', '누른 점의 이름이 보인다');
  await page.fill('#selected-label', '주방 식탁');
  project = await getProject(page);
  check(project.points[1].label === '주방 식탁', '측정한 곳의 이름을 바꾼다');
  check((await text(page, '#summary-headline')) === '주방 식탁 쪽이 느립니다', '바꾼 이름이 요약에 반영된다');

  // 다시 측정
  await throttle(base, 30, 5);
  await page.tap('#btn-selected-remeasure');
  await page.waitForSelector('#panel-run:not([hidden])');
  await page.waitForSelector('#panel-selected:not([hidden])', { timeout: 20_000 });
  project = await getProject(page);
  check(project.points.length === 3 && near(project.points[1].down, 30, 0.2), '같은 자리에서 다시 재면 값이 바뀐다', `${project.points[1].down.toFixed(1)} Mbps`);
  check(project.points[1].label === '주방 식탁', '다시 재도 이름은 그대로다');

  // 취소
  await throttle(base, 2, 5);
  await tapMap(page, 3, 4.5);
  await page.waitForSelector('#panel-pending:not([hidden])');
  await page.tap('#btn-pending-start');
  await page.waitForSelector('#panel-run:not([hidden])');
  await page.waitForTimeout(700);
  await shot(page, '07-running', { fullPage: false });
  await page.tap('#btn-run-cancel');
  await page.waitForSelector('#panel-pending:not([hidden])');
  project = await getProject(page);
  check(project.points.length === 3, '측정을 취소하면 기록이 늘지 않는다');

  // 연결 실패 (일부러 끊은 요청의 콘솔 오류는 세지 않는다)
  const problemsBeforeAbort = problems.length;
  await page.route('**/__down*', (route) => route.abort());
  await page.tap('#btn-pending-start');
  await page.waitForSelector('#panel-error:not([hidden])');
  check((await text(page, '#error-message')).includes('연결'), '연결에 실패하면 이유를 알려 준다', await text(page, '#error-message'));
  await shot(page, '08-error', { fullPage: false });
  await page.unroute('**/__down*');
  check(problems.slice(problemsBeforeAbort).every((m) => m.includes('ERR_FAILED')), '끊은 요청 말고 다른 오류는 없다');
  problems.length = problemsBeforeAbort;
  await throttle(base, 45, 5);
  await page.tap('#btn-error-retry');
  await page.waitForSelector('#panel-selected:not([hidden])', { timeout: 20_000 });
  project = await getProject(page);
  check(project.points.length === 4 && near(project.points[3].down, 45, 0.2), '다시 시도하면 측정된다', `${project.points[3]?.down}`);

  // 지우기와 되돌리기
  await page.tap('#btn-selected-delete');
  project = await getProject(page);
  check(project.points.length === 3, '측정 기록을 지운다');
  check(await visible(page, '#toast-action'), '지운 뒤 되돌리기를 보여 준다');
  await page.tap('#toast-action');
  project = await getProject(page);
  check(project.points.length === 4 && near(project.points[3].down, 45, 0.2), '되돌리면 기록이 돌아온다');

  // 새로 고침
  await page.reload();
  await page.waitForSelector('#screen-map:not([hidden])');
  check((await page.locator('#results-body tr').count()) === 4, '새로 고쳐도 기록이 남아 있다');
  check(await visible(page, '#legend'), '새로 고쳐도 지도가 그려진다');

  // 이미지 저장
  await page.locator('#btn-save-image').scrollIntoViewIfNeeded();
  const [download] = await Promise.all([page.waitForEvent('download'), page.tap('#btn-save-image')]);
  const saved = await download.path();
  const png = fs.readFileSync(saved);
  const isPng = png.subarray(1, 4).toString() === 'PNG';
  check(isPng && png.readUInt32BE(16) === 1080 && png.readUInt32BE(20) > 1000, '결과를 1080 픽셀 너비 PNG로 저장한다', `${png.readUInt32BE(16)}×${png.readUInt32BE(20)}`);
  check(/^wifi-map-\d{8}\.png$/.test(download.suggestedFilename()), '파일 이름에 날짜가 들어간다', download.suggestedFilename());
  if (SHOTS) fs.copyFileSync(saved, path.join(SHOTS, '09-share-image.png'));

  // 평면 수정
  await page.locator('#btn-edit-plan').scrollIntoViewIfNeeded();
  await page.tap('#btn-edit-plan');
  await page.waitForSelector('#screen-editor:not([hidden])');
  check(!(await visible(page, '#btn-editor-back')), '측정 기록이 있으면 처음으로 버튼을 숨긴다');
  await mouseDrag(page, [1, 6], [6, 10]);
  await page.tap('#btn-editor-done');
  await page.waitForSelector('#screen-map:not([hidden])');
  project = await getProject(page);
  check(project.plan.rooms.length === 3 && project.points.length === 4, '평면을 고쳐도 측정 기록은 남는다');
  check((await text(page, '#map-hint')).includes('아직 재지 않은 방'), '재지 않은 방이 생기면 다음에 잴 곳을 알려 준다', await text(page, '#map-hint'));
  await shot(page, '10-after-edit');

  // 모두 지우기
  await page.locator('#btn-reset').scrollIntoViewIfNeeded();
  await page.tap('#btn-reset');
  check(await visible(page, '#reset-confirm'), '모두 지우기 전에 한 번 더 묻는다');
  await page.tap('#btn-reset-cancel');
  check((await getProject(page)) !== null, '취소하면 지우지 않는다');
  await page.tap('#btn-reset');
  await page.tap('#btn-reset-confirm');
  await page.waitForSelector('#screen-start:not([hidden])');
  check((await getProject(page)) === null, '모두 지우면 저장된 기록도 사라진다');

  check(problems.length === 0, '콘솔 오류가 없다', problems.join(' | '));
  await context.close();
}

async function simpleMode(browser, base) {
  console.log('\n[평면 없이 재기]');
  const context = await browser.newContext({ viewport: { width: 360, height: 700 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'ko-KR' });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(base);
  await page.tap('#btn-simple');
  await page.waitForSelector('#screen-map:not([hidden])');
  check(!(await visible(page, '#map-card')), '평면 없이 재면 지도가 없다');
  check(await visible(page, '#panel-add'), '이름을 적고 바로 잴 수 있다');
  check((await text(page, '#summary-detail')).includes('첫 측정'), '첫 측정을 추가하라고 안내한다');

  await throttle(base, 50, 5);
  await page.locator('#place-chips .chip', { hasText: '거실' }).tap();
  check((await page.inputValue('#place-name')) === '거실', '이름 버튼이 입력란을 채운다');
  await page.tap('#btn-add-measure');
  await page.waitForSelector('#panel-run:not([hidden])');
  await page.waitForSelector('#panel-add:not([hidden])', { timeout: 20_000 });
  let project = await getProject(page);
  check(project.points.length === 1 && project.points[0].x === null && near(project.points[0].down, 50, 0.2), '위치 없이 이름만으로 기록된다', JSON.stringify(project.points[0]));
  check((await page.inputValue('#place-name')) === '', '측정 뒤 입력란이 비워진다');
  check((await text(page, '#toast-text')).includes('거실'), '측정 결과를 알림으로 보여 준다');

  await throttle(base, 10, 5);
  await page.fill('#place-name', '작은방');
  await page.press('#place-name', 'Enter');
  await page.waitForSelector('#panel-run:not([hidden])');
  await page.waitForSelector('#panel-add:not([hidden])', { timeout: 20_000 });
  project = await getProject(page);
  check(project.points.length === 2, '엔터로도 측정을 시작한다');
  check((await text(page, '#summary-headline')) === '작은방 쪽이 느립니다', '방끼리 비교한 결과를 보여 준다', await text(page, '#summary-headline'));

  // 이름 없이도 잴 수 있다
  await throttle(base, 30, 5);
  await page.tap('#btn-add-measure');
  await page.waitForSelector('#panel-run:not([hidden])');
  await page.waitForSelector('#panel-add:not([hidden])', { timeout: 20_000 });
  check((await text(page, '#results-body')).includes('측정 3'), '이름이 없으면 순번으로 부른다');
  await shot(page, '11-simple');

  await page.locator('#results-body tr').nth(1).locator('button').tap();
  check(await visible(page, '#panel-selected'), '표에서 골라 상세를 본다');
  check(problems.length === 0, '콘솔 오류가 없다', problems.join(' | '));
  await context.close();
}

async function imagePlanFlow(browser, base) {
  console.log('\n[평면도 사진 올리기]');
  const context = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, locale: 'ko-KR', colorScheme: 'dark' });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(base);

  await page.setInputFiles('#file-input', { name: 'note.png', mimeType: 'image/png', buffer: Buffer.from('사진이 아닌 내용') });
  await page.waitForSelector('#start-error:not([hidden])');
  check((await text(page, '#start-error')).includes('열 수 없습니다'), '열 수 없는 파일이면 알려 준다');
  check(await visible(page, '#screen-start'), '열 수 없는 파일이면 시작 화면에 머문다');

  await page.setInputFiles('#file-input', { name: 'plan.png', mimeType: 'image/png', buffer: floorPlanPng() });
  await page.waitForSelector('#screen-map:not([hidden])');
  let project = await getProject(page);
  check(project.plan.kind === 'image' && project.plan.w === 100 && project.plan.h === 75, '사진 비율대로 평면이 만들어진다', `${project.plan.w}×${project.plan.h}`);
  check(project.plan.image.startsWith('data:image/jpeg'), '사진은 줄여서 이 기기에 저장한다');
  check(!(await visible(page, '#btn-edit-plan')), '사진 평면에는 평면 수정 버튼이 없다');

  await throttle(base, 90, 5);
  await tapMap(page, 25, 20);
  await page.waitForSelector('#panel-pending:not([hidden])');
  check((await page.inputValue('#pending-label')) === '', '사진 평면에서는 이름이 비어 있다');
  await page.fill('#pending-label', '거실');
  await page.tap('#btn-pending-start');
  await page.waitForSelector('#panel-selected:not([hidden])', { timeout: 20_000 });
  await throttle(base, 15, 5);
  await measureAt(page, 80, 60);
  await throttle(base, 40, 5);
  await measureAt(page, 75, 20);
  project = await getProject(page);
  check(project.points.length === 3 && project.points[0].label === '거실', '사진 위에 찍은 위치가 기록된다');
  check(Math.abs(project.points[1].x - 80) < 2 && Math.abs(project.points[1].y - 60) < 2, '누른 자리가 평면 좌표로 저장된다', `${project.points[1].x}, ${project.points[1].y}`);
  check(await visible(page, '#legend'), '사진 위에도 색 지도가 그려진다');
  await page.tap('#btn-selected-close');
  await shot(page, '12-image-dark');

  await page.reload();
  await page.waitForSelector('#screen-map:not([hidden])');
  await page.waitForTimeout(300);
  const drawn = await page.evaluate(() => {
    const canvas = document.getElementById('map-canvas');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let lightPixels = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) lightPixels += 1;
    return lightPixels / (data.length / 4);
  });
  check(drawn > 0.05, '새로 고쳐도 올린 사진이 보인다', `밝은 픽셀 ${(drawn * 100).toFixed(1)}%`);
  check(problems.length === 0, '콘솔 오류가 없다', problems.join(' | '));
  await context.close();
}

async function sampleAndDesktop(browser, base) {
  console.log('\n[예시 보기, 넓은 화면]');
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, locale: 'ko-KR' });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto(base);
  await page.click('#btn-sample');
  await page.waitForSelector('#screen-map:not([hidden])');
  check(await visible(page, '#sample-banner'), '예시라는 안내가 보인다');
  check((await getProject(page)) === null, '예시는 저장하지 않는다');
  check(!(await visible(page, '#btn-router')) && !(await visible(page, '#btn-reset')), '예시에서는 수정 버튼을 숨긴다');

  const rect = await page.locator('#map-canvas').boundingBox();
  await page.mouse.click(rect.x + rect.width * 0.5, rect.y + rect.height * 0.55);
  check(!(await visible(page, '#panel-pending')), '예시에서는 측정 위치를 잡지 않는다');

  await page.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
  await page.waitForTimeout(100);
  check((await visible(page, '#map-tooltip')) && (await text(page, '#map-tooltip')).includes('추정'), '마우스를 올리면 추정값을 보여 준다', await text(page, '#map-tooltip').catch(() => ''));
  await shot(page, '13-sample-desktop');

  await page.locator('#results-body tr').first().locator('button').click();
  check(await visible(page, '#panel-selected'), '예시에서도 점을 골라 볼 수 있다');
  check(!(await visible(page, '#btn-selected-delete')), '예시에서는 지우기 버튼이 없다');
  await page.keyboard.press('Escape');
  check(!(await visible(page, '#panel-selected')), 'Esc로 닫는다');

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(150);
  await shot(page, '14-sample-dark');
  await page.click('#btn-sample-exit');
  await page.waitForSelector('#screen-start:not([hidden])');
  check(problems.length === 0, '콘솔 오류가 없다', problems.join(' | '));
  await context.close();
}

// ───── 실행 ─────

const server = createServer({ testHooks: true });
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
try {
  await drawAndMeasure(browser, base);
  await simpleMode(browser, base);
  await imagePlanFlow(browser, base);
  await sampleAndDesktop(browser, base);
} catch (err) {
  failures.push(`실행 중 오류: ${err.message}`);
  console.error(err);
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

console.log(`\n통과 ${passed}개, 실패 ${failures.length}개`);
if (failures.length) {
  for (const f of failures) console.log(`  ✖ ${f}`);
  process.exit(1);
}
