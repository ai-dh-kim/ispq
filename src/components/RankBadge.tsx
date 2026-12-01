// 순위 판정 배지(2026-12-01): 국내 3사 Speed Test 지표에서 "차이가 의미 있는지"를 표시한다.
// 숫자 크기만으로 순위를 매기지 않고, 같은 날끼리의 차이를 모아 앞설 확률이 90% 이상일 때만 '>', 미만이면 '≈'(구분 안 됨).
//   기간 = 상단 '기간'(최소 7일), 세 사업자 모두 값이 있는 마지막 날까지.
//   앞설 확률 = 같은 날 차이의 평균 ÷ 표준오차를 정규분포로 환산(부트스트랩과 거의 같고 훨씬 빠름).
//   연속된 날끼리 닮는 경향은 반영하지 않아 확신도가 약간 높게 나올 수 있다 — 기준을 90%로 높게 둔 이유.

import { Fragment, useMemo } from 'react';
import { METRIC_BY_ID } from '../data/metrics.ts';
import { ISP_BY_ID, COMBINE_GROUPS } from '../data/isps.ts';
import { colorForIsp } from '../theme.ts';
import { RANGES, T, type RangeKey } from '../config.ts';
import type { QualityData } from '../types.ts';

const DAY = 86400000;
const KR3 = ['lgu', 'skb', 'kt'];
const SIG = 0.9;
const SHORT: Record<string, string> = { skb: 'SKB', 'lgu-3786': 'LG U+ 3786', 'lgu-17858': 'LG U+ 17858' };

// LG U+는 ASN 2개를 따로 고르는 구조 — 둘 다 고르면 통합(lgu), 하나만 고르면 그 ASN으로 비교(MetricChart의 합산 규칙과 같음).
function krIds(selected: string[]): string[] {
  return KR3.flatMap((id) => {
    const units = COMBINE_GROUPS[id];
    if (selected.includes(id) || (units && units.every((u) => selected.includes(u)))) return [id];
    return units ? units.filter((u) => selected.includes(u)) : [];
  });
}

// 표준정규 누적분포(Abramowitz-Stegun 7.1.26 근사, 오차 < 1.5e-7).
function phi(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

interface Props {
  metricId: string;
  data: QualityData;
  selectedIsps: string[];
  range: RangeKey;
  colorIndex: (ispId: string) => number;
}

export default function RankBadge({ metricId, data, selectedIsps, range, colorIndex }: Props) {
  const metric = METRIC_BY_ID[metricId];
  const r = useMemo(() => {
    if (metric.source !== 'cfspeed') return null;
    const isps = krIds(selectedIsps);
    if (isps.length < 2) return null;
    const axis = data.tiers.coarse?.t;
    const vals = isps.map((i) => data.series[i]?.[metricId]?.coarse?.[0]);
    if (!axis || vals.some((v) => !v)) return null;
    let last = -1;
    for (let k = axis.length - 1; k >= 0; k--) if (vals.every((v) => v![k] != null)) { last = k; break; }
    if (last < 0) return null;
    const days = Math.max(7, Math.round(RANGES[range].ms / DAY));
    const from = axis[last] - (days - 1) * DAY;
    const idx: number[] = [];
    for (let k = 0; k <= last; k++) if (axis[k] >= from) idx.push(k);
    const sign = metric.higherIsBetter ? 1 : -1;
    const mean = vals.map((v) => {
      const xs = idx.map((k) => v![k]).filter((x): x is number => x != null);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
    });
    // a가 b보다 나을 확률(같은 날끼리)
    const prob = (a: number, b: number): number | null => {
      const d = idx.filter((k) => vals[a]![k] != null && vals[b]![k] != null).map((k) => sign * (vals[a]![k]! - vals[b]![k]!));
      if (d.length < 3) return null;
      const m = d.reduce((x, y) => x + y, 0) / d.length;
      const sd = Math.sqrt(d.reduce((x, y) => x + (y - m) ** 2, 0) / (d.length - 1));
      if (sd === 0) return m > 0 ? 1 : m < 0 ? 0 : 0.5;
      return phi(m / (sd / Math.sqrt(d.length)));
    };
    const order = isps.map((_, j) => j).sort((a, b) => sign * (mean[b] - mean[a]));
    const links = order.slice(0, -1).map((a, k) => prob(a, order[k + 1]));
    if (links.some((p) => p == null)) return null;
    return { isps, order, mean, links: links as number[], days };
  }, [data, metricId, selectedIsps, range, metric]);

  if (!r) return null;
  const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1));
  const pct = (p: number) => (p >= 0.995 ? '99+' : (p * 100).toFixed(0));
  return (
    <div className="rank-badge" title={T.rankTip}>
      <span className="rank-label">{T.rankLabel(r.days)}</span>
      <span className="rank-row">
        {r.order.map((j, k) => {
          const id = r.isps[j];
          return (
            <Fragment key={id}>
              <span className="rank-chip" style={{ ['--c' as string]: colorForIsp(colorIndex(id), id) }}>
                {SHORT[id] ?? ISP_BY_ID[id]?.name ?? id} <small>{fmt(r.mean[j])}{metric.unit}</small>
              </span>
              {k < r.links.length && (
                <span className={`rank-op ${r.links[k] >= SIG ? 'sig' : 'tie'}`}
                  title={`${T.rankOdds} ${pct(r.links[k])}%`}>
                  {r.links[k] >= SIG ? '>' : '≈'}<small>{pct(r.links[k])}%</small>
                </span>
              )}
            </Fragment>
          );
        })}
      </span>
    </div>
  );
}
