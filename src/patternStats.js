// 패턴 이벤트 → 분석 (간격, 순서, 다음 패턴 예측).
// 녹화본 하나든 보스의 녹화본 여러 개든 같은 방식으로 계산한다.

const DEDUPE_WINDOW = 1.5; // 같은 패턴이 이 시간 안에 두 번 찍히면 하나로 본다 (자동+직접 표시 중복 등)

export function cleanEvents(events = [], fightStart = 0) {
  const sorted = [...events].filter((e) => e.t >= fightStart).sort((a, b) => a.t - b.t);
  const lastByPid = new Map();
  const out = [];
  for (const e of sorted) {
    const prev = lastByPid.get(e.pid);
    if (prev != null && e.t - prev <= DEDUPE_WINDOW) continue;
    lastByPid.set(e.pid, e.t);
    out.push({ ...e, rel: e.t - fightStart });
  }
  return out;
}

const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

/**
 * @param lists 녹화본마다 cleanEvents 결과 배열 (간격·순서는 녹화본 안에서만 잰다)
 */
export function analyze(lists, patterns) {
  const count = new Map(patterns.map((p) => [p.id, 0]));
  const gaps = new Map(patterns.map((p) => [p.id, []]));
  const firsts = new Map(patterns.map((p) => [p.id, []]));
  const trans = new Map(); // pid -> Map(nextPid -> {count, gapSum})
  let total = 0;
  let end = 0;
  let runs = 0;

  for (const events of lists) {
    if (!events.length) continue;
    runs++;
    total += events.length;
    end = Math.max(end, events.at(-1).rel);
    const last = new Map();
    events.forEach((e, i) => {
      if (!count.has(e.pid)) return;
      count.set(e.pid, count.get(e.pid) + 1);
      if (last.has(e.pid)) gaps.get(e.pid).push(e.rel - last.get(e.pid));
      else firsts.get(e.pid).push(e.rel);
      last.set(e.pid, e.rel);

      const n = events[i + 1];
      if (!n) return;
      if (!trans.has(e.pid)) trans.set(e.pid, new Map());
      const m = trans.get(e.pid);
      const cur = m.get(n.pid) ?? { count: 0, gapSum: 0 };
      cur.count++;
      cur.gapSum += n.rel - e.rel;
      m.set(n.pid, cur);
    });
  }

  const perPattern = patterns.map((p) => {
    const g = gaps.get(p.id);
    return {
      pattern: p,
      count: count.get(p.id),
      first: avg(firsts.get(p.id)),
      avgGap: avg(g),
      minGap: g.length ? Math.min(...g) : null,
      maxGap: g.length ? Math.max(...g) : null,
    };
  });

  const next = patterns.map((p) => {
    const m = trans.get(p.id);
    if (!m) return { pattern: p, options: [] };
    const sum = [...m.values()].reduce((n, v) => n + v.count, 0);
    const options = [...m.entries()]
      .map(([pid, v]) => ({ pid, count: v.count, prob: v.count / sum, avgGap: v.gapSum / v.count }))
      .sort((x, y) => y.count - x.count);
    return { pattern: p, options };
  });

  return { perPattern, next, total, end, runs };
}

export const fmtTime = (sec) => {
  if (sec == null || Number.isNaN(sec) || !Number.isFinite(sec)) return '—';
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

export const fmtBytes = (n) => {
  if (!n) return '0 MB';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${(n / 1024 ** 2).toFixed(n >= 100 * 1024 ** 2 ? 0 : 1)} MB`;
};
