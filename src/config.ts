// 범위/버킷/티어 매핑 + UI 문구 (한국어). 단일 출처.
import type { TierKey } from './types.ts';

// 실데이터 보유 범위(Cloudflare IQI·Speed Test ~90일)에 맞춰 최대 90일까지만 제공.
// (180일·1년은 빈 구간만 보여 제거 — 2026-07-06. 데이터가 쌓이면 다시 추가 가능.)
export type RangeKey = '24h' | '2d' | '7d' | '30d' | '90d';
export type ViewKey = '10min' | '1hour' | '1day';
// 일별 지표의 추이 보기(2026-11-11): 하루 값이 크게 출렁여(국내 Speed Test 하루 변화 중앙값 60~100Mbps)
// 그래프를 읽기 어려워, 각 날짜에 '그날 포함 직전 N일 하루 값의 중앙값'(이동 중앙값)을 그리는 선택지.
// 데이터는 그대로이고 화면 표시만 바뀐다. 중앙값이라 저표본일의 극단값에 덜 흔들린다.
// 2026-11-17: 28일 → 30일(사용자 지정). 차트마다 체크박스·일수로 따로 바꿀 수 있고, 여기 값은 모든 차트의 기본값.
export type TrendKey = 'off' | '7d' | '30d';
export const TRENDS: Record<TrendKey, { label: string; days: number }> = {
  off: { label: '끔 (하루 값)', days: 0 },
  '7d': { label: '7일 이동 중앙값', days: 7 },
  '30d': { label: '30일 이동 중앙값', days: 30 },
};

const DAY = 86400000;

export interface RangeDef {
  label: string;
  ms: number;
  tier: TierKey; // 이 범위에서 사용할 데이터 티어
}

// 범위가 커질수록 더 거친 티어를 사용해 단일 파일 크기 유지.
export const RANGES: Record<RangeKey, RangeDef> = {
  '24h': { label: '최근 24시간', ms: DAY, tier: 'fine' },
  '2d': { label: '최근 2일', ms: 2 * DAY, tier: 'fine' },
  '7d': { label: '최근 7일', ms: 7 * DAY, tier: 'mid' },
  '30d': { label: '최근 30일', ms: 30 * DAY, tier: 'mid' },
  '90d': { label: '최근 90일', ms: 90 * DAY, tier: 'coarse' },
};

export interface ViewDef {
  label: string;
  ms: number;
  baseMin: number;
  threshTier: 'fine' | 'mid' | 'coarse'; // 저표본 임계값 선택 (FR-03)
}

export const VIEWS: Record<ViewKey, ViewDef> = {
  '10min': { label: '10분', ms: 10 * 60 * 1000, baseMin: 10, threshTier: 'fine' },
  '1hour': { label: '1시간', ms: 60 * 60 * 1000, baseMin: 60, threshTier: 'mid' },
  '1day': { label: '1일', ms: DAY, baseMin: 1440, threshTier: 'coarse' },
};

// 각 티어의 기본 해상도(분). 모크 생성기와 공유.
export const TIER_BASE_MIN: Record<TierKey, number> = { fine: 10, mid: 60, coarse: 1440 };

// 티어에서 선택 가능한 버킷 뷰 (티어 기본 해상도 이상만 허용).
export const TIER_VIEWS: Record<TierKey, ViewKey[]> = {
  fine: ['10min', '1hour', '1day'],
  mid: ['1hour', '1day'],
  coarse: ['1day'],
};

// UI 문구 (한국어)
export const T = {
  appTitle: 'ISP Service Quality Dashboard',
  modeSim: '시뮬레이션 데이터',
  modeLive: '실시간',
  metric: '지표',
  source: '출처',
  bucket: '집계 단위',
  trend: '추이',
  trendNotice: (days: number) =>
    `진한 선은 그날 포함 직전 ${days}일 하루 값의 중앙값(이동 중앙값), 같은 색의 옅은 가는 선은 하루 값입니다(같은 축). 체크를 끄면 이 차트는 하루 값만 표시합니다.`,
  trendOffNotice: '꺼짐 — 이 차트는 하루 값만 표시합니다. 체크하면 이동 중앙값 추이를 겹쳐 봅니다.',
  trendToggle: '📈 추이 보기',
  trendTitle: (days: number) => ` · ${days}일 추이`,
  trendDailyLabel: '그날 하루 값',
  trendDailyN: (n: number) => `측정 ${n.toLocaleString()}건`,
  range: '기간',
  themeDark: '다크',
  themeLight: '라이트',
  resetButton: '초기화',
  ispPanelTitle: '조회 대상 ISP 선택',
  ispSelected: (n: number) => `${n}개 ASN 선택됨`,
  searchPlaceholder: '이름 또는 ASN으로 검색…',
  selectShown: '표시 항목 선택',
  clearAll: '전체 해제',
  ispHelp: '한국 통신사는 상단 고정, 해외 통신사는 국가별 그룹(접기 가능). 저표본 버킷은 차트와 툴팁에 표시됩니다.',
  dataGenerated: '데이터 생성',
  grid: '기준 해상도',
  retention: '보존',
  chartTitle: (metric: string, view: string) => `${metric} — ${view} 버킷`,
  emptyIsp: '하나 이상의 통신사를 선택하세요.',
  // 보이는 구간에 값이 없을 때(고장이 아님을 알림, 2026-11-17)
  emptyWindowTitle: '이 기간·집계 단위에는 표시할 값이 없습니다 (오류 아님)',
  emptyWindowMlab: 'M-Lab 자료는 1~2일 늦게 발행되고 10분 단위 자료가 없습니다. 상단에서 기간을 7일 이상으로 늘리거나 집계 단위를 1일로 바꾸면 보입니다.',
  emptyWindowGeneric: '선택한 기간에 아직 들어온 측정값이 없습니다. 상단에서 기간을 늘리거나 집계 단위를 1일로 바꿔 보세요.',
  loading: '불러오는 중…',
  loadError: '데이터를 불러오지 못했습니다',
  runMock: 'npm run mock 으로 quality_data.json 을 생성하세요.',
  tooltipMedian: '중앙값',
  tooltipTotal: '총 측정 수',
  tooltipTrimmed: '제외된 이상치',
  tooltipRetained: '유효 데이터 비율',
  lowSampleWarn: '⚠ 측정 수 적음 — 해석에 주의',
  unitHops: '홉',
  // 스트리밍 품질 — 등급(rating_grade)
  ratingGrade: '품질 등급',
  // 지표 출처 표기 (제목 옆 ⓘ 호버)
  citeSource: '출처',
  // 지표별 실데이터/시뮬 태그
  liveTag: '실데이터',
  simTag: '시뮬',
  liveMixed: '일부 실데이터',
  // 표본 수 미제공 지표(noSamples) — 툴팁 반복 대신 차트 상단 공지에 한 번만 표시(2026-07-10).
  noSampleNote: '표본 수는 측정 제공처가 공개하지 않아 실측값만 표시됩니다.',
  // 순위 판정 배지(RankBadge, 2026-12-01)
  rankLabel: (days: number) => `순위 판정 · 최근 ${days}일 평균 · 같은 날끼리 비교`,
  rankOdds: '앞설 확률',
  rankTip: '같은 날 두 사업자의 값 차이를 모아, 왼쪽 사업자가 오른쪽보다 나을 확률을 계산했습니다. 90% 이상이면 ">", 미만이면 "≈"(차이가 의미 있다고 보기 어려움)로 표시합니다. 기간은 상단 「기간」(최소 7일)을 따릅니다.',
  // 근거 등급 태그 (제목 옆). A=제공사 직접측정 / B=공개 원측정값의 표준 집계 / C=공개값+스펙 임계 파생
  gradeTag: { A: '직접측정', B: '집계', C: '파생' } as Record<'A' | 'B' | 'C', string>,
  gradeTip: {
    A: '제공사가 그 지표 자체를 직접 측정·공개한 값',
    B: '공개된 원측정값을 표준 방식으로 집계한 값',
    C: '공개 원측정값에 공개 스펙 임계값을 적용해 파생한 값(직접 측정 아님)',
  } as Record<'A' | 'B' | 'C', string>,
  // 실데이터 지연 고지
  delayTitle: '⏱ 실데이터 지연 안내',
  delayBody: '실측 지표는 제공처(사이트)마다 데이터 갱신·발표 시차가 달라, 최신 지점이 현재보다 다소 뒤처질 수 있습니다. 참고하세요.',
  // M-Lab 기반 지표 차트별 지연 공지 (마지막 실데이터 날짜 포함)
  mlabDelayNotice: (last: string | null) =>
    `ℹ M-Lab 공개 데이터(BigQuery)는 약 1~2일 지연 발행됩니다. 그래서 최신 약 1~2일 구간은 비어 있고, X축은 새 M-Lab 데이터가 들어올 때만 진행됩니다${last ? ` (현재 마지막: ${last})` : ''}.`,
  // 일별 수집(dailyCadence) 지표 공지. window = 날짜별 값이 실제로 담는 기간(metrics.ts windowNote) —
  // 출처가 하루치를 주지 않는 지표(누적 집계)를 "일별 값"으로 오해하지 않게 지표마다 따로 적는다(2026-11-11).
  dailyDelayNotice: (last: string | null, window?: string) =>
    `ℹ ${window ?? '각 날짜 값은 그날 하루의 값입니다.'} 항상 1일 버킷으로 표시되며, X축은 새 데이터가 들어올 때만 진행됩니다${last ? ` (현재 마지막: ${last})` : ''}.`,
  // 요약 패널 (종합지표)
  summaryTitle: '종합지표',
  summaryScopeKr: '대한민국 통신 3사',
  summaryScopeAll: '전체 ISP',
  summaryWindow: (d: number) => `최근 ${d}일 평균`,
  summaryDaysLabel: '기간(일)',
  summaryToggleForeign: '해외 포함',
  summaryNoChange: (d: number) => `최근 ${d}일, 이전 30일 대비 뚜렷한 변화 없음 (±10% 미만)`,
  summaryWorse: '악화',
  summaryBetter: '개선',
  summaryMethod:
    '각 지표의 마지막 실데이터 시점 기준 최근 기간 평균을 표시된 ISP 간 상대 순위로 비교합니다(절대 등급 아님). 변화 카드는 해당 기간 평균 vs 이전 30일 평균의 변화율이며, ±10% 이상만 표시합니다. 실측값의 산술 비교로 만든 파생 지표입니다.',
  summaryJumpTip: '클릭하면 해당 지표 차트로 이동',
  // 스크린샷
  screenshotButton: '스크린샷',
  screenshotCapturing: '캡처 중…',
};
