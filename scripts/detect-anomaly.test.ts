// detect-anomaly.ts 자체 검증 — 실데이터로 (1) 현재 발동 0건인지, (2) 합성 변조로 트리거별 발동·1회 발송·해소가
// 동작하는지 확인한다. 외부 호출 없음. 실행: npm run alerts:test  (실패 시 exit 1 → CI에서 바로 드러남)

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate, emptyState, buildMailHtml, buildReport, digestData, prevWeekWindow, splitActive, newsItems, chartGuides, weekDeviations, TRIGGERS, CACHE_NAMES, KR3, type AlertState } from './detect-anomaly.ts';
import { extractSeries, weeklyChartSvg, svgToPng, renderWeeklyCharts, CHART_ISPS } from './weekly-charts.ts';
import { tmpdir } from 'node:os';
import type { QualityData } from '../src/types.ts';

const __dir = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(__dir, '../public');
let failures = 0;
const ok = (cond: boolean, msg: string) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; };
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// (isp, metric) coarse의 마지막 n개 유효 '완결일' 값을 f(기존값)로 치환 — 판정기와 같이 부분일(오늘 버킷)은 건너뜀
function patchTail(d: QualityData, isp: string, metric: string, n: number, f: (v: number, i: number) => number) {
  const blk = d.series[isp][metric].coarse; const v = blk[0]; const axis = d.tiers.coarse.t;
  const generated = Date.parse(d.generatedAt);
  let done = 0;
  for (let i = v.length - 1; i >= 0 && done < n; i--) if (v[i] != null && axis[i] + 86400000 <= generated) { v[i] = f(v[i] as number, i); done++; }
  if (done < n) throw new Error(`patchTail: ${isp}/${metric} 유효일 부족`);
}
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
// 마지막 n개 완결일을 '직전 28일 중앙값 × factor'로 치환 — 추세가 있는 지표(KT NIA 1G 업로드 43일간 +12%)에서도
// 기준선 대비 하락폭이 정확히 (1-factor)가 되게 한다(현재값×factor로는 상승 추세만큼 덜 떨어진다).
function patchTailVsBase(d: QualityData, isp: string, metric: string, n: number, factor: number) {
  const v = d.series[isp][metric].coarse[0]; const axis = d.tiers.coarse.t; const generated = Date.parse(d.generatedAt);
  const idx: number[] = []; for (let i = v.length - 1; i >= 0; i--) if (v[i] != null && axis[i] + 86400000 <= generated) idx.push(i);
  const base = median(idx.slice(n, n + 28).map((i) => v[i] as number));
  for (const i of idx.slice(0, n)) v[i] = base * factor;
}

async function main() {
  const real = JSON.parse(await readFile(resolve(PUBLIC, 'quality_data.json'), 'utf8')) as QualityData;
  // 국내 Speed Test 다운·업로드는 2026-11-11부터 그날 하루 값이라(§20) 실데이터에서도 S1·S2가 수시로 충족된다.
  // 이 테스트는 판정 로직을 검증하는 것이므로, 이 두 지표만 값을 중앙값으로 고정해 '조용한 기준 상태'를 만든다
  // (다른 지표는 실데이터 그대로). 합성 하락도 이 고정 기준선 대비라 정확히 계산된다.
  for (const isp of KR3) for (const m of ['downloadBandwidth', 'uploadBandwidth']) {
    const v = real.series[isp]?.[m]?.coarse?.[0];
    if (!v) continue;
    const mid = median(v.filter((x): x is number => x != null));
    for (let i = 0; i < v.length; i++) if (v[i] != null) v[i] = mid;
  }
  const caches: Record<string, string | null> = {};
  for (const n of CACHE_NAMES) {
    // 첫 수집 전에는 파일이 없을 수 있다(cfspeed_daily 등 신규 캐시) → 실데이터 기준 판정이 흔들리지 않게 생성 시각으로 간주.
    try { caches[n] = JSON.parse(await readFile(resolve(PUBLIC, `${n}_cache.json`), 'utf8')).generatedAt; }
    catch { caches[n] = real.generatedAt; console.log(`  (참고) ${n}_cache.json 없음 — 생성 시각으로 간주`); }
  }
  const now = Date.parse(real.generatedAt) + 2 * 3600000; // 생성 2시간 뒤 판정 가정
  const run = (d: QualityData, prev: AlertState = emptyState(), t = now, c = caches) => evaluate({ data: d, cacheGeneratedAt: c, now: t, prev });

  console.log('\n[1] 실데이터 기준 — 발동 0건이어야 함');
  const base = run(real);
  ok(base.events.length === 0, `이벤트 ${base.events.length}건 ${base.events.map((e) => e.key).join(',')}`);

  console.log('\n[2] 트리거별 합성 발동');
  const cases: { key: string; mutate: (d: QualityData) => void }[] = [
    { key: 'A1:kt:rise', mutate: (d) => patchTail(d, 'kt', 'ipv6', 3, () => 5) },
    { key: 'A1:skb:rise', mutate: (d) => patchTail(d, 'skb', 'ipv6', 3, () => 1.0) },
    { key: 'A2:lgu:rise', mutate: (d) => patchTail(d, 'lgu', 'ipv6', 3, () => 35) },
    { key: 'A2:lgu:drop', mutate: (d) => patchTail(d, 'lgu', 'ipv6', 7, () => 8) },
    { key: 'A3:kt:rise', mutate: (d) => patchTail(d, 'kt', 'dnssec', 3, () => 12) },
    { key: 'A3:lgu:rise', mutate: (d) => patchTail(d, 'lgu', 'dnssec', 3, () => 10) },
    { key: 'A4:skb:drop', mutate: (d) => patchTail(d, 'skb', 'dnssec', 7, () => 20) },
    { key: 'A5:lgu:rise', mutate: (d) => { const b = median(d.series.lgu.rpkiValid.coarse[0].filter((x): x is number => x != null).slice(-31, -3)); patchTail(d, 'lgu', 'rpkiValid', 3, () => b + 12); } },
    { key: 'A6:kt:loss', mutate: (d) => patchTail(d, 'kt', 'packetLoss', 2, () => 0.4) },
    { key: 'S1:kt:drop', mutate: (d) => patchTailVsBase(d, 'kt', 'downloadBandwidth', 3, 0.85) },
    { key: 'S2:skb:drop', mutate: (d) => patchTailVsBase(d, 'skb', 'uploadBandwidth', 3, 0.85) },
    { key: 'S3:lgu:drop', mutate: (d) => patchTailVsBase(d, 'lgu', 'niaDl1g', 3, 0.85) },
    { key: 'S4:kt:drop', mutate: (d) => patchTailVsBase(d, 'kt', 'niaUl1g', 3, 0.85) },
  ];
  for (const c of cases) {
    const d = clone(real); c.mutate(d);
    const r = run(d);
    const keys = r.events.map((e) => e.key);
    ok(keys.includes(c.key) && r.events.length === 1, `${c.key} → ${keys.join(',') || '없음'}`);
  }

  console.log('\n[3] 경계·게이트');
  { const d = clone(real); patchTail(d, 'kt', 'ipv6', 2, () => 5); ok(run(d).events.length === 0, 'A1 2일만 충족 → 미발동 (3일 연속 필요)'); }
  { const d = clone(real); patchTail(d, 'kt', 'packetLoss', 1, () => 0.4); ok(run(d).events.length === 0, 'A6 1일 튐 → 미발동'); }
  { const d = clone(real); patchTail(d, 'kt', 'ipv6', 3, () => 0.9); ok(run(d).events.length === 0, 'A1 0.9% → 미발동 (임계 1.0)'); }
  { // A3 표본 게이트: 값은 넘지만 마지막 날 k가 급감 → 그날 제외돼 2일만 남아 미발동
    const d = clone(real); patchTail(d, 'kt', 'dnssec', 3, () => 12);
    const kArr = d.series.kt.dnssec.coarse[2]; for (let i = kArr.length - 1; i >= 0; i--) if (kArr[i] != null) { kArr[i] = 10; break; }
    ok(run(d).events.length === 0, 'A3 저표본일 제외 → 미발동');
  }
  { const d = clone(real); patchTail(d, 'lgu', 'ipv6', 7, () => 12); ok(run(d).events.length === 0, 'A2 하락 12% → 미발동 (임계 10)'); }
  { const d = clone(real); patchTailVsBase(d, 'kt', 'downloadBandwidth', 3, 0.93); ok(run(d).events.length === 0, 'S1 -7% → 미발동 (임계 -10%)'); }
  { const d = clone(real); patchTailVsBase(d, 'kt', 'downloadBandwidth', 2, 0.8); ok(run(d).events.length === 0, 'S1 -20% 2일만 → 미발동 (3일 연속 필요)'); }
  { const d = clone(real); patchTailVsBase(d, 'kt', 'niaUl1g', 3, 0.85); ok(run(d).events.length === 1, 'S4 상승 추세 지표도 기준선 대비 -15%면 발동'); }

  console.log('\n[4] 1회 발송 원칙 + 해소');
  { const d = clone(real); patchTail(d, 'kt', 'ipv6', 3, () => 5);
    const r1 = run(d); const r2 = run(d, r1.state);
    ok(r1.events.length === 1 && r2.events.length === 0, `첫 판정 ${r1.events.length}건 → 같은 상태 재판정 ${r2.events.length}건`);
    ok(Object.keys(r2.state.active).length === 1, `활성 알림 유지 ${Object.keys(r2.state.active).join(',')}`);
    // 해소: 값이 정상으로 돌아와 7일 → clear 1건
    const d2 = clone(real); // 원본(0.0X%)이 곧 '정상 7일'
    const r3 = run(d2, r2.state);
    ok(r3.events.length === 1 && r3.events[0].type === 'clear' && !r3.state.active['A1:kt:rise'], `정상 복귀 → ${r3.events.map((e) => `${e.type}:${e.key}`).join(',')}`);
    const d3 = clone(real); patchTail(d3, 'kt', 'ipv6', 3, () => 0.1); // 마지막 3일만 정상, 그 앞은 원본(정상) → 7일 미충족이므로 해소
    ok(run(d3, r2.state).events.length === 1, '정상 7일 연속이면 해소');
    const d4 = clone(real); patchTail(d4, 'kt', 'ipv6', 7, (_, i) => (i % 2 ? 5 : 0.1)); // 7일 중 일부만 충족 → 발동도 해소도 아님
    ok(run(d4, r2.state).events.length === 0, '7일 중 일부만 충족 → 활성 유지(이벤트 없음)');
  }

  console.log('\n[5] D 그룹');
  { const r = run(real, emptyState(), Date.parse(real.generatedAt) + 25 * 3600000); ok(r.events.some((e) => e.key === 'D1-a:quality_data'), `25h 미갱신 → ${r.events.map((e) => e.key).join(',')}`); }
  { const r = run(real, emptyState(), Date.parse(real.generatedAt) + 20 * 3600000); ok(!r.events.some((e) => e.key.startsWith('D1-a')), '20h → D1-a 미발동'); }
  { const c = { ...caches, steam: new Date(now - 80 * 3600000).toISOString() }; const r = run(real, emptyState(), now, c); ok(r.events.length === 1 && r.events[0].key === 'D1-b:steam', `steam 80h → ${r.events.map((e) => e.key).join(',')}`); }
  { const c = { ...caches, nia: null }; const r = run(real, emptyState(), now, c); ok(r.events.some((e) => e.key === 'D1-b:nia'), 'nia 캐시 없음 → D1-b:nia'); }
  // 주간 수집(cfspeed_daily)은 허용 9일: 8일 미갱신은 정상, 10일이면 발동.
  { const c = { ...caches, cfspeed_daily: new Date(now - 8 * 86400000).toISOString() }; const r = run(real, emptyState(), now, c); ok(!r.events.some((e) => e.key === 'D1-b:cfspeed_daily'), 'cfspeed_daily 8일 → 미발동(주간 수집)'); }
  { const c = { ...caches, cfspeed_daily: new Date(now - 10 * 86400000).toISOString() }; const r = run(real, emptyState(), now, c); ok(r.events.some((e) => e.key === 'D1-b:cfspeed_daily'), 'cfspeed_daily 10일 → D1-b 발동'); }
  { // D2: steam 그룹 전 사업자 마지막 3일을 4일 전 값으로 고정
    const d = clone(real);
    for (const isp of d.isps) { const v = d.series[isp]?.steamDownload?.coarse?.[0]; if (!v) continue; const idx: number[] = []; for (let i = v.length - 1; i >= 0 && idx.length < 4; i--) if (v[i] != null) idx.push(i); if (idx.length === 4) for (const i of idx.slice(0, 3)) v[i] = v[idx[3]]; }
    const r = run(d); ok(r.events.length === 1 && r.events[0].key === 'D2:steam', `steam 3일 동일 → ${r.events.map((e) => e.key).join(',')}`);
    const r2 = run(real, r.state); ok(r2.events.some((e) => e.type === 'clear' && e.key === 'D2:steam'), '변동 재개 → 즉시 해소');
  }
  { // D1-a 해소는 즉시
    const r1 = run(real, emptyState(), Date.parse(real.generatedAt) + 25 * 3600000);
    const r2 = run(real, r1.state, Date.parse(real.generatedAt) + 26 * 3600000, caches); // 여전히 오래됨 → 이벤트 없음
    const fresh = clone(real); fresh.generatedAt = new Date(Date.parse(real.generatedAt) + 26 * 3600000).toISOString();
    const r3 = run(fresh, r1.state, Date.parse(real.generatedAt) + 26 * 3600000, caches);
    ok(r2.events.length === 0 && r3.events.length === 1 && r3.events[0].type === 'clear', `D1-a 유지 ${r2.events.length}건 · 갱신 후 ${r3.events.map((e) => e.type).join(',')}`);
  }

  console.log('\n[6] 보고서·메일 렌더링');
  { const html = buildMailHtml(base, real, caches, now, { runUrl: 'https://example/run/1' });
    ok(html.includes('국내 3사 대표 지표 순위') && html.includes('A1') && html.includes('D2') && html.includes('이상 없음') && html.includes('example/run/1'), 'HTML 메일: 순위·판정 현황·상태·링크 포함');
    ok(!html.includes('<style') && !/display:\s*(flex|grid)/.test(html), 'HTML 메일: <style>·flex·grid 미사용(메일 클라이언트 호환)');
    const md = buildReport(base, real, caches, now); ok(md.includes('| 지표 | 1위 |') && md.includes('A1:kt:rise · IPv6 채택률 (Cloudflare Radar) · KT — 최근값'), 'markdown 보고서: 표·판정 상세(지표명·대상) 포함');
    ok(html.includes('IPv6 채택률 (Cloudflare Radar)') && html.includes('유선 IPv6 서비스 개시 신호') && html.includes('quality_data.json 갱신 시각') && html.includes('트리거 · 지표'), 'HTML 판정 현황: 지표명·의미·D 대상 표기');
    ok(base.checks.every((c) => c.metric && c.meaning), '모든 판정 항목에 지표명·의미 존재'); }
  { const d = clone(real); patchTail(d, 'kt', 'ipv6', 3, () => 5); const rr = run(d);
    const html = buildMailHtml(rr, d, caches, now, { test: true });
    ok(html.includes('신규 발동') && html.includes('A1:kt:rise') && html.includes('테스트 발송') && html.includes('발동 중'), 'HTML 메일: 발동 카드·활성 상태·테스트 표기');
    const w = prevWeekWindow(now), wk = buildMailHtml({ ...rr, events: [] }, d, caches, now, { week: w });
    ok([html, wk].every((h) => h.includes('신규 알림 1건') && h.includes('과거 알림 0건') && h.split('🔴 신규 발동 · A1:kt:rise').length === 2 && h.includes('알림 발생 <b>') && !h.includes('지난주 이벤트')), '갓 발동한 알림은 신규(일별·주간 메일 모두)');
    // KST 날짜로 13일째까지 신규, 14일째부터 과거. 기준은 since가 아니라 발동 시각.
    const at = (iso: string) => { const st = clone(rr.state); st.history = [{ ...st.history.at(-1)!, at: iso }]; return st; };
    const st = at('2026-12-21T00:22:43Z'); // 12/21 09:22 KST 발동
    const d13 = splitActive(st, Date.parse('2027-01-03T14:59:00Z')), d14 = splitActive(st, Date.parse('2027-01-03T21:15:00Z')); // 1/3 23:59 · 1/4 06:15 KST
    ok(d13.fresh.length === 1 && d13.fresh[0].days === 13 && !d13.past.length, '13일째는 신규');
    ok(!d14.fresh.length && d14.past.length === 1 && d14.past[0].days === 14, '14일째(월요일 주간 메일 시각)부터 과거');
    const refire = clone(st); refire.history.unshift({ ...st.history[0], at: '2026-11-01T00:00:00Z' });
    ok(splitActive(refire, Date.parse('2026-12-28T00:00:00Z')).fresh.length === 1, '해소 후 재발동하면 마지막 발동일 기준으로 다시 신규');
    const noHist = clone(st); noHist.history = [];
    ok(Object.values(splitActive(noHist, now)).flat().length === 1, '이력이 없으면 since로 대신 계산');
    // 신규 알림 목록: 지난주에 알린 것은 한 번만, 지난주보다 앞서 알렸어도 14일이 안 됐으면 포함, 14일이 지나면 제외
    const list = (iso: string, nowIso: string) => { const t = Date.parse(nowIso); return newsItems({ ...rr, events: [], state: at(iso) }, t, prevWeekWindow(t)).fires; };
    const lw = list('2026-12-21T00:22:43Z', '2026-12-27T22:00:00Z');
    ok(lw.length === 1 && lw[0].atKst === '2026-12-21 09:22' && !!lw[0].since, `지난주 알림 1번만 · 발생 일시 ${lw[0]?.atKst}`);
    ok(list('2026-12-20T00:22:43Z', '2026-12-29T00:00:00Z').length === 1, '지난주 이전이라도 14일 미만 미해소면 포함');
    ok(list('2026-12-01T00:22:43Z', '2026-12-29T00:00:00Z').length === 0, '14일 지난 알림은 신규 목록에서 빠짐'); }

  console.log('\n[7] 주간 요약 (지난주 월~일 창)');
  { // 2026-09-09(수) 09:00 KST → 지난주 = 8/31(월)~9/6(일)
    const w = prevWeekWindow(Date.UTC(2026, 8, 9, 0, 0)); // 00:00Z = 09:00 KST
    ok(w.label === '8/31(월)~9/6(일)' && new Date(w.from).toISOString().slice(0, 10) === '2026-08-31' && new Date(w.to).toISOString().slice(0, 10) === '2026-09-07', `창 ${w.label} (${new Date(w.from).toISOString().slice(0, 10)}~)`);
    const mon = prevWeekWindow(Date.UTC(2026, 8, 6, 22, 0)); // 9/6(일) 22:00Z = 9/7(월) 07:00 KST → 월요일 아침 실행
    ok(mon.label === '8/31(월)~9/6(일)', `월요일 아침 실행도 같은 창: ${mon.label}`);
    const sun = prevWeekWindow(Date.UTC(2026, 8, 6, 12, 0)); // 9/6(일) 21:00 KST → 아직 그 전주
    ok(sun.label === '8/24(월)~8/30(일)', `일요일 밤은 전주 창: ${sun.label}`);
    const dg = digestData(real, caches, now, w);
    const dl = dg.ranks.find((m) => m.id === 'downloadBandwidth')!;
    // 수동 계산과 대조: kt 다운로드의 8/31~9/6 평균
    const axis = real.tiers.coarse.t, v = real.series.kt.downloadBandwidth.coarse[0]; let s = 0, n = 0;
    for (let i = 0; i < axis.length; i++) if (v[i] != null && axis[i] >= w.from && axis[i] < w.to) { s += v[i] as number; n++; }
    const kt = dl.cells.find((c) => c.isp === 'kt')!;
    ok(n === 7 && Math.abs((kt.v ?? 0) - s / n) < 1e-9, `kt 다운로드 지난주 평균 ${kt.v?.toFixed(1)} (버킷 ${n}개) = 수동 계산`);
    ok(dl.cells.every((c) => c.rank != null && c.delta != null) && new Set(dl.cells.map((c) => c.rank)).size === 3, `순위 1~3 부여 · 전전주 대비 Δ 계산: ${dl.cells.map((c) => `${c.isp}=${c.rank}위 ${c.delta!.toFixed(1)}%`).join(' ')}`);
    const html = buildMailHtml(base, real, caches, now, { week: w });
    ok(html.includes('주간 요약 — 지난주 8/31(월)~9/6(일)') && html.includes('신규 알림 없음') && /[▲▼]|보합/.test(html), 'HTML 주간 요약: 제목·신규 알림·Δ 표시');
    const md = buildReport(base, real, caches, now, w);
    ok(md.startsWith('# 주간 요약 (8/31(월)~9/6(일))') && md.includes('신규 알림 0건'), 'markdown 주간 요약 제목·신규 알림 수'); }

  console.log('\n[8] 주간 추이 차트 (SVG → PNG)');
  { const w = prevWeekWindow(Date.UTC(2026, 8, 9, 0, 0));
    const ser = extractSeries(real, 'downloadBandwidth', w.from);
    ok(ser.length === 3 && ser.every((s) => s.weeks.length === 3 && s.weeks.every((wk) => wk.length === 7)), '시리즈: 3사 × 3주 × 7일');
    const ktLastWeek = ser.find((s) => s.isp === 'kt')!.weeks[0];
    ok(ktLastWeek.filter((x) => x != null).length === 7 && ktLastWeek[0] === real.series.kt.downloadBandwidth.coarse[0][real.tiers.coarse.t.indexOf(w.from)], 'kt 지난주 월요일 값 = coarse 버킷 값');
    const svg = weeklyChartSvg(ser, ['8/31', '9/1', '9/2', '9/3', '9/4', '9/5', '9/6'], 'Mbps');
    ok(svg.startsWith('<svg') && (svg.match(/<path /g) ?? []).length === 9 && (svg.match(/<circle /g) ?? []).length === 21, `SVG: 선 9개(3사×3주) · 지난주 점 21개 (${(svg.match(/<path /g) ?? []).length}/${(svg.match(/<circle /g) ?? []).length})`);
    // 결측이 있으면 선이 끊긴다(M 명령이 늘어남)
    const gap = clone(ser); gap[0].weeks[0][3] = null;
    ok((weeklyChartSvg(gap, ['a', 'b', 'c', 'd', 'e', 'f', 'g'], '').match(/M[\d.]+ [\d.]+/g) ?? []).length === 10, '결측일은 선을 끊음');
    const png = svgToPng(svg);
    ok(png.length > 2000 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47, `PNG 변환 ${(png.length / 1024).toFixed(0)}KB, 시그니처 정상`);
    const dir = resolve(tmpdir(), `ispq-charts-${Date.now()}`);
    const charts = await renderWeeklyCharts(real, w.from, [{ id: 'latency', short: 'RTT', unit: 'ms' }, { id: 'ipv6', short: 'IPv6', unit: '%' }], dir);
    ok(charts.length === 2 && charts.every((c) => c.bytes > 1000 && c.file.startsWith('weekly-')), `renderWeeklyCharts: ${charts.map((c) => `${c.file} ${(c.bytes / 1024).toFixed(0)}KB`).join(', ')}`);
    const html = buildMailHtml(base, real, caches, now, { week: w, charts, chartBase: 'https://x/y' });
    ok(html.includes('지표별 지난주 추이 + 트리거 판정') && html.includes('https://x/y/weekly-latency.png') && html.includes('<img '), 'HTML 주간 메일: 추이 섹션 + 차트 URL');
    // 차트↔판정 연계: ipv6 카드 안에 A1·A2 행이, latency 카드엔 "트리거 없음"이, A/S 행은 카드 밖 표에 중복되지 않음
    const ipv6Card = html.slice(html.indexOf('weekly-ipv6.png'), html.indexOf('weekly-ipv6.png') + 6000);
    ok(ipv6Card.includes('>A1<') && ipv6Card.includes('>A2<') && ipv6Card.includes('≥ 1% · 3일 연속') && (ipv6Card.match(/>—</g) ?? []).length === 5, 'IPv6 카드에 A1·A2 규칙 행(3행) · 미대상 ISP 셀 5개 — (A1: LGU / A2 상승·하락: KT·SKB)');
    ok(html.length < 95 * 1024, `주간 HTML ${(html.length / 1024).toFixed(0)}KB < 95KB (Gmail 102KB 클립 여유)`);
    ok(html.includes('트리거 없음 · 순위 비교용') && html.includes('운영 트리거 판정 현황') && (html.match(/IPv6 채택률 \(Cloudflare Radar\)/g) ?? []).length <= 1, 'RTT 카드 "트리거 없음" · 카드 밖 표는 D만');
    const g = chartGuides(real, w);
    ok(g.ipv6?.some((x) => x.isp === 'kt' && x.y === 1 && x.label === 'A1 ≥ 1') && g.ipv6?.filter((x) => x.isp === 'lgu').length === 2, `임계선: ipv6 KT 1% · LGU 2개 (${g.ipv6?.map((x) => `${x.isp}:${x.label}`).join(' ')})`);
    const s1 = g.downloadBandwidth?.find((x) => x.isp === 'kt');
    // 국내 Speed Test가 하루치로 바뀌어(§20) 수준이 Radar 누적과 달라졌다 — 범위는 넉넉히, 환산 규칙(라벨)만 엄격히.
    ok(!!s1 && s1.y > 100 && s1.y < 600 && s1.label === 'S1 -10%', `상대 임계 환산: S1 KT 기준선×0.9 = ${s1?.y.toFixed(1)}`);
    const svgG = weeklyChartSvg(ser, ['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'Mbps', g.downloadBandwidth ?? []);
    ok((svgG.match(/stroke-dasharray/g) ?? []).length === 3 && svgG.includes('S1 -10%'), '차트에 임계 점선 3개(3사) + 라벨');
    const svgIpv6 = weeklyChartSvg(extractSeries(real, 'ipv6', w.from), ['a', 'b', 'c', 'd', 'e', 'f', 'g'], '%', g.ipv6 ?? []);
    ok(svgIpv6.includes('(own scale)') && !svgG.includes('(own scale)'), 'IPv6(수준 1000배 차)는 패널별 눈금, 다운로드는 공유 눈금');
    // 라벨에 ≤ 같은 특수문자·이스케이프 대상이 있어도 PNG 변환이 깨지지 않아야 함(2026-09-09 '<=' 로 XML 파싱 실패했던 회귀)
    const pngG = svgToPng(weeklyChartSvg(extractSeries(real, 'ipv6', w.from), ['a', 'b', 'c', 'd', 'e', 'f', 'g'], '%', [...(g.ipv6 ?? []), { isp: 'kt', y: 0.5, label: 'x <= 1 & y' }]));
    ok(pngG.length > 2000 && pngG[0] === 0x89, `임계 라벨(≤·<·&) 포함 PNG 변환 ${(pngG.length / 1024).toFixed(0)}KB`); }

  console.log('\n[9] A5 하락 규칙 (2026-09-14 추가)');
  { // 실데이터 검증: SKB RPKI가 8/31에 10.06%→6.95%로 떨어졌다. 그 시점(9/2 = 3일째)에 규칙이 있었다면 발동했어야 한다.
    // generatedAt만 9/3으로 당기면 9/2까지가 '완결일'이 되어 당시 판정이 그대로 재현된다(부분일 제외 로직 이용).
    const past = clone(real); past.generatedAt = '2026-09-03T00:00:00.000Z';
    const rPast = run(past, emptyState(), Date.parse(past.generatedAt) + 2 * 3600000);
    ok(rPast.events.some((e) => e.key === 'A5:skb:drop'), `사건 당시(9/2) 발동했을 것 — ${rPast.events.map((e) => e.key).join(',') || '없음'}`);
    // 지금은 안 울린다: SKB가 7.32%로 일부 회복 + 28일 중앙값이 10.0으로 내려와 낙폭 2.68%p < 3%p.
    // 롤링 기준선은 지속 이동을 서서히 '새 정상'으로 흡수한다 — 뒤늦게 규칙을 넣어도 소급 발동하지 않는다.
    const r = run(real);
    ok(!r.events.some((e) => e.key === 'A5:skb:drop'), '현재는 미발동 — 기준선이 이동을 흡수(소급 발동 없음)');
    ok(!r.events.some((e) => e.key === 'A5:kt:drop' || e.key === 'A5:lgu:drop'), 'KT·LG U+는 미발동(최대 하락 0.5%p 수준)');
    // 경계: -2.5%p면 미발동(임계 3%p)
    const d = clone(real);
    const v = d.series.lgu.rpkiValid.coarse[0], axis = d.tiers.coarse.t, gen = Date.parse(d.generatedAt);
    const idx: number[] = []; for (let i = v.length - 1; i >= 0 && idx.length < 31; i--) if (v[i] != null && axis[i] + 86400000 <= gen) idx.push(i);
    const base = median(idx.slice(3, 31).map((i) => v[i] as number));
    for (const i of idx.slice(0, 3)) v[i] = base - 2.5;
    ok(!run(d).events.some((e) => e.key === 'A5:lgu:drop'), '-2.5%p → 미발동 (임계 3%p)');
    for (const i of idx.slice(0, 3)) v[i] = base - 3.5;
    ok(run(d).events.some((e) => e.key === 'A5:lgu:drop'), '-3.5%p 3일 연속 → 발동');
    // 차트 임계선에도 하락선이 그려져야 함
    const g = chartGuides(real, prevWeekWindow(Date.UTC(2026, 8, 9, 0, 0)));
    ok(g.rpkiValid?.filter((x) => x.label.includes('-3pp')).length === 3, `A5 하락 점선 3사분 (${g.rpkiValid?.map((x) => x.label).join(' ')})`); }

  console.log('\n[10] 지난주 이탈 Top N');
  { const w = prevWeekWindow(Date.UTC(2026, 8, 14, 0, 0)); // 9/14(월) → 지난주 9/7~9/13
    const ids = ['latency', 'downloadBandwidth', 'uploadBandwidth', 'niaDl1g', 'niaUl1g', 'ipv6', 'dnssec', 'rpkiValid', 'packetLoss'];
    const devs = weekDeviations(real, w, ids);
    ok(devs.length > 0 && devs.length <= 5, `${devs.length}건 (상한 5) — ${devs.map((x) => `${x.day} ${x.metricId}/${x.isp} ${x.pct.toFixed(1)}%`).join(' · ')}`);
    ok(new Set(devs.map((x) => `${x.metricId}:${x.isp}`)).size === devs.length, '(지표,ISP)별 1건씩 — 지속 이동이 표를 독점하지 않음');
    ok(devs.every((x, i) => i === 0 || Math.abs(devs[i - 1].pct) >= Math.abs(x.pct)), '|이탈%| 내림차순 정렬');
    ok(devs.every((x) => x.z >= 4), '전부 자기 변동폭의 4배 이상');
    // 요일 효과 제거 확인: LG U+ IPv6 토요일(평소 주말이 +23%)은 올라오면 안 된다
    ok(!devs.some((x) => x.metricId === 'ipv6' && x.isp === 'lgu'), '주말 효과(LG U+ IPv6 토/일)는 요일 기준선으로 걸러짐');
    ok(devs.every((x) => x.byDow), '기준선은 같은 요일 표본 사용(byDow)');
    // 합성 급락을 넣으면 1위로 올라와야 함
    const d = clone(real);
    const axis = d.tiers.coarse.t, v = d.series.kt.downloadBandwidth.coarse[0];
    const hit = axis.findIndex((t) => t >= w.from + 2 * 86400000 && t < w.from + 3 * 86400000);
    if (hit >= 0 && v[hit] != null) v[hit] = (v[hit] as number) * 0.5;
    const d2 = weekDeviations(d, w, ids);
    ok(d2[0]?.metricId === 'downloadBandwidth' && d2[0].isp === 'kt' && d2[0].pct < -40, `합성 -50% 급락이 1위 (${d2[0]?.pct.toFixed(1)}%)`);
    const html = buildMailHtml(run(d), d, caches, now, { week: w });
    ok(html.includes('지난주 이탈 Top 5') && html.includes('평소 변동의'), 'HTML 주간 메일에 이탈 표 포함');
    const md = buildReport(run(d), d, caches, now, w);
    ok(md.includes('### 지난주 이탈 Top 5'), 'markdown 보고서에도 포함'); }

  console.log('\n[11] 정의 무결성');
  ok(TRIGGERS.every((t) => t.isps.every((i) => real.series[i]?.[t.metric])), '트리거의 모든 (isp, metric)이 데이터에 존재');
  ok(KR3.every((i) => real.series[i]), 'KR3 존재');
  ok(KR3.join() === CHART_ISPS.join() && KR3[0] === 'lgu', `순위표·판정 열 순서 = 차트 패널 순서 (${KR3.join(' · ')})`);
  ok(new Set(TRIGGERS.flatMap((t) => t.rules.map((r) => `${t.id}:${r.key}`))).size === TRIGGERS.reduce((n, t) => n + t.rules.length, 0), '규칙 키 중복 없음');

  console.log(`\n${failures ? `실패 ${failures}건` : '전부 통과'}`);
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
