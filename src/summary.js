// 측정 결과를 한두 문장으로 정리한다. 판정 기준은 README에 적어 둔다.

export const ENOUGH_MBPS = 25; // 고화질 영상 시청에 넉넉한 수준으로 잡은 기준
const UNEVEN_RATIO = 3; // 가장 빠른 곳이 가장 느린 곳의 몇 배 이상이면 "차이가 크다"고 볼지

function withDown(points) {
  return points.filter((p) => Number.isFinite(p.down) && p.down > 0);
}

export function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function pointName(point, index) {
  const label = (point.label || '').trim();
  return label || `측정 ${index + 1}`;
}

/**
 * @returns {{
 *   count:number, verdict:'empty'|'few'|'all-good'|'all-slow'|'weak-spot',
 *   fastest?:object, slowest?:object, ratio?:number, percent?:number,
 *   medianDown?:number, uneven?:boolean
 * }}
 */
export function summarize(points) {
  const measured = withDown(points);
  const count = measured.length;
  if (count === 0) return { count, verdict: 'empty' };

  let fastest = measured[0];
  let slowest = measured[0];
  for (const p of measured) {
    if (p.down > fastest.down) fastest = p;
    if (p.down < slowest.down) slowest = p;
  }
  const ratio = fastest.down / slowest.down;
  const base = {
    count,
    fastest,
    slowest,
    ratio,
    percent: Math.round((slowest.down / fastest.down) * 100),
    medianDown: median(measured.map((p) => p.down)),
    uneven: ratio >= UNEVEN_RATIO,
  };
  if (count < 2) return { ...base, verdict: 'few' };
  if (slowest.down >= ENOUGH_MBPS) return { ...base, verdict: 'all-good' };
  if (fastest.down < ENOUGH_MBPS) return { ...base, verdict: 'all-slow' };
  return { ...base, verdict: 'weak-spot' };
}

const fmt = (v) => (v >= 10 ? String(Math.round(v)) : (Math.round(v * 10) / 10).toFixed(1));

// 숫자로 끝나는 이름은 읽는 소리의 받침을 따른다(0 영, 1 일, 3 삼, 6 육, 7 칠, 8 팔).
const DIGIT_HAS_FINAL = { 0: true, 1: true, 2: false, 3: true, 4: false, 5: false, 6: true, 7: true, 8: true, 9: false };

/**
 * 낱말 끝소리에 맞는 조사를 붙인다. 예: topic('거실') → '거실은', topic('주방') → '주방은', topic('방 2') → '방 2는'.
 * 한글이나 숫자로 끝나지 않으면 둘을 함께 적는다.
 */
export function withParticle(word, withFinal, withoutFinal) {
  const text = String(word).trim();
  const last = text.charAt(text.length - 1);
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) {
    return text + ((code - 0xac00) % 28 !== 0 ? withFinal : withoutFinal);
  }
  if (last >= '0' && last <= '9') return text + (DIGIT_HAS_FINAL[last] ? withFinal : withoutFinal);
  return `${text}${withFinal}(${withoutFinal})`;
}

/**
 * 화면에 보여 줄 문장들.
 * @param {ReturnType<typeof summarize>} s
 * @param {{names:Map<string,string>, hasRouter:boolean, hasPlan:boolean}} ctx
 * @returns {{headline:string, detail:string, advice:string}}
 */
export function describe(s, ctx) {
  const name = (p) => ctx.names.get(p.id) || '이름 없는 곳';
  if (s.verdict === 'empty') {
    return {
      headline: '아직 측정한 곳이 없습니다',
      detail: ctx.hasPlan ? '측정할 위치를 지도에서 누르세요.' : '아래 버튼으로 첫 측정을 추가하세요.',
      advice: '',
    };
  }
  if (s.verdict === 'few') {
    return {
      headline: `${name(s.fastest)} ${fmt(s.fastest.down)} Mbps`,
      detail: '다른 곳도 재면 서로 비교할 수 있습니다.',
      advice: '',
    };
  }

  const compare = `가장 빠른 곳은 ${name(s.fastest)}(${fmt(s.fastest.down)} Mbps), 가장 느린 곳은 ${name(s.slowest)}(${fmt(s.slowest.down)} Mbps)입니다.`;

  if (s.verdict === 'all-good') {
    return {
      headline: `잰 곳 모두 ${ENOUGH_MBPS} Mbps 이상입니다`,
      detail: compare,
      advice: s.uneven
        ? `${withParticle(name(s.slowest), '은', '는')} ${name(s.fastest)}의 ${s.percent}% 수준이지만, 쓰는 데 불편할 속도는 아닙니다.`
        : '',
    };
  }
  if (s.verdict === 'all-slow') {
    return {
      headline: `잰 곳 모두 ${ENOUGH_MBPS} Mbps 미만입니다`,
      detail: compare,
      advice:
        '집 전체가 느리다면 와이파이 위치보다 인터넷 회선이나 공유기 자체가 원인일 수 있습니다. 공유기 바로 옆에서도 재 보세요.',
    };
  }
  return {
    headline: `${name(s.slowest)} 쪽이 느립니다`,
    detail: `${compare} ${withParticle(name(s.slowest), '은', '는')} ${name(s.fastest)}의 ${s.percent}% 수준입니다.`,
    advice: ctx.hasRouter
      ? `공유기를 ${name(s.slowest)} 쪽으로 옮기거나, 공유기와 ${name(s.slowest)} 사이에 중계기(메시)를 두는 방법이 있습니다.`
      : `공유기를 ${name(s.slowest)} 쪽으로 옮기거나 그 사이에 중계기(메시)를 두는 방법이 있습니다. 지도에 공유기 위치를 표시해 두면 보기 쉽습니다.`,
  };
}
