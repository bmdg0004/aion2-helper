import { useEffect, useMemo, useRef, useState } from 'react';
import { searchCharacters, getCharacterInfo, getCharacterEquipment, profileImageUrl } from './api.js';
import { summarize } from './gear.js';

export const ROSTER_KEY = 'aion2-roster';
export const rosterKey = (c) => `${c.serverId}:${decodeURIComponent(c.characterId)}`;

export function loadRoster() {
  try {
    return JSON.parse(localStorage.getItem(ROSTER_KEY) || '[]');
  } catch {
    return [];
  }
}
export function saveRoster(list) {
  try {
    localStorage.setItem(ROSTER_KEY, JSON.stringify(list));
  } catch {
    /* 저장 실패는 무시 */
  }
}

const stripTags = (s = '') => s.replace(/<[^>]+>/g, '');

// "이름", "이름 서버", "서버 이름", "이름@서버" 형식 한 줄을 { name, serverId } 로
function parseLine(line, servers) {
  const tokens = line.split(/[@\s,\t/]+/).filter(Boolean);
  if (!tokens.length) return null;
  let serverId = '';
  const rest = [];
  for (const t of tokens) {
    const s = !serverId && servers.find((sv) => sv.serverName === t || sv.serverShortName === t);
    if (s) serverId = String(s.serverId);
    else rest.push(t);
  }
  const name = rest.join('');
  return name ? { name, serverId } : null;
}

// 동시에 너무 많이 부르지 않도록 n개씩만 실행
async function runLimited(items, n, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}

const COLUMNS = [
  { key: 'combatPower', label: '전투력' },
  { key: 'itemLevel', label: '아이템레벨' },
  { key: 'level', label: '레벨' },
  { key: 'enchantSum', label: '강화 합계' },
  { key: 'exceedSum', label: '돌파 합계' },
  { key: 'daevanion', label: '데바니온' },
];

function toRow(entry, info, equip) {
  const p = info.profile ?? {};
  const s = summarize(info, equip);
  const boards = info.daevanion?.boardList ?? [];
  const open = boards.reduce((n, b) => n + (b.openNodeCount ?? 0), 0);
  const total = boards.reduce((n, b) => n + (b.totalNodeCount ?? 0), 0);
  return {
    ...entry,
    name: p.characterName ?? entry.name,
    serverName: p.serverName ?? entry.serverName,
    className: p.className ?? '',
    raceName: p.raceName ?? '',
    level: p.characterLevel ?? 0,
    image: p.profileImage,
    combatPower: s.combatPower,
    itemLevel: s.itemLevel ?? 0,
    enchantSum: s.enchantSum,
    exceedSum: s.exceedSum,
    daevanion: total ? Math.round((open / total) * 1000) / 10 : 0,
  };
}

export default function Ranking({ servers, roster, setRoster, onOpen }) {
  const [data, setData] = useState({}); // rosterKey -> row | { error }
  const [loadingKeys, setLoadingKeys] = useState(new Set());
  const [paste, setPaste] = useState('');
  const [adding, setAdding] = useState(false);
  const [unresolved, setUnresolved] = useState([]); // { line, candidates[] }
  const [sortKey, setSortKey] = useState('combatPower');
  const [serverFilter, setServerFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const fetched = useRef(new Set());

  const load = async (entries) => {
    const keys = entries.map(rosterKey);
    keys.forEach((k) => fetched.current.add(k));
    setLoadingKeys((s) => new Set([...s, ...keys]));
    await runLimited(entries, 2, async (e) => {
      const k = rosterKey(e);
      try {
        const [info, equip] = await Promise.all([
          getCharacterInfo(e.characterId, e.serverId),
          getCharacterEquipment(e.characterId, e.serverId),
        ]);
        setData((d) => ({ ...d, [k]: toRow(e, info, equip) }));
      } catch (error) {
        setData((d) => ({ ...d, [k]: { ...e, error: String(error.message || error) } }));
      } finally {
        setLoadingKeys((s) => {
          const n = new Set(s);
          n.delete(k);
          return n;
        });
      }
    });
  };

  // 목록에 새로 들어온 캐릭터만 불러온다
  useEffect(() => {
    const fresh = roster.filter((e) => !fetched.current.has(rosterKey(e)));
    if (fresh.length) load(fresh);
  }, [roster]);

  const addEntries = (entries) =>
    setRoster((list) => {
      const have = new Set(list.map(rosterKey));
      return [...list, ...entries.filter((e) => !have.has(rosterKey(e)))];
    });

  const fromResult = (c) => ({
    characterId: c.characterId,
    serverId: c.serverId,
    name: stripTags(c.name),
    serverName: c.serverName,
  });

  const addPasted = async () => {
    const lines = paste.split(/\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return;
    setAdding(true);
    const found = [];
    const pending = [];
    await runLimited(lines, 2, async (line) => {
      const q = parseLine(line, servers);
      if (!q) return;
      try {
        const r = await searchCharacters({ keyword: q.name, serverId: q.serverId, page: 1, size: 30 });
        const exact = (r.list ?? []).filter((c) => stripTags(c.name) === q.name);
        if (exact.length === 1) found.push(fromResult(exact[0]));
        else pending.push({ line, candidates: exact.length ? exact : r.list ?? [] });
      } catch (e) {
        pending.push({ line, candidates: [], error: String(e.message || e) });
      }
    });
    addEntries(found);
    setUnresolved(pending);
    setPaste('');
    setAdding(false);
  };

  const remove = (e) => {
    const k = rosterKey(e);
    fetched.current.delete(k);
    setRoster((list) => list.filter((x) => rosterKey(x) !== k));
    setData((d) => {
      const n = { ...d };
      delete n[k];
      return n;
    });
  };

  const refreshAll = () => load(roster);

  const rows = useMemo(() => {
    const all = roster.map((e) => data[rosterKey(e)] ?? { ...e, pending: true });
    return all
      .filter((r) => !serverFilter || String(r.serverId) === serverFilter)
      .filter((r) => !classFilter || r.className === classFilter);
  }, [roster, data, serverFilter, classFilter]);

  const ranked = useMemo(() => {
    const ok = rows.filter((r) => !r.pending && !r.error);
    const rest = rows.filter((r) => r.pending || r.error);
    ok.sort((a, b) => (b[sortKey] ?? 0) - (a[sortKey] ?? 0));
    return [...ok, ...rest];
  }, [rows, sortKey]);

  const serverOptions = useMemo(() => {
    const m = new Map();
    roster.forEach((e) => m.set(String(e.serverId), data[rosterKey(e)]?.serverName ?? e.serverName));
    return [...m.entries()];
  }, [roster, data]);
  const classOptions = useMemo(
    () => [...new Set(Object.values(data).map((r) => r.className).filter(Boolean))],
    [data],
  );

  const okRows = ranked.filter((r) => !r.pending && !r.error);
  const avg = (k) => (okRows.length ? okRows.reduce((n, r) => n + (r[k] ?? 0), 0) / okRows.length : 0);

  return (
    <section>
      <div className="panel">
        <h3>캐릭터 추가</h3>
        <p className="muted small-note">
          한 줄에 한 명씩 붙여 넣으세요. <code>이름</code>, <code>이름 서버</code>, <code>이름@서버</code> 모두 돼요.
          캐릭터 상세 화면의 “랭킹에 추가” 버튼으로도 넣을 수 있어요.
        </p>
        <textarea
          rows={4}
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
          placeholder={'아이온온 시엘\n아이온3@마르쿠탄'}
        />
        <div className="row-actions">
          <button onClick={addPasted} disabled={adding || !paste.trim()}>{adding ? '찾는 중…' : '추가'}</button>
        </div>

        {unresolved.length > 0 && (
          <div className="unresolved">
            <h4>확인이 필요한 이름</h4>
            {unresolved.map((u, i) => (
              <div key={i} className="unresolved-item">
                <div>
                  <strong>{u.line}</strong>{' '}
                  <span className="muted">
                    {u.error ? `조회 실패: ${u.error}` : u.candidates.length ? '— 여러 명이거나 정확히 일치하지 않아요. 골라 주세요:' : '— 찾지 못했어요.'}
                  </span>
                </div>
                <div className="chips">
                  {u.candidates.slice(0, 12).map((c) => (
                    <button
                      key={`${c.serverId}-${c.characterId}`}
                      onClick={() => {
                        addEntries([fromResult(c)]);
                        setUnresolved((l) => l.filter((_, j) => j !== i));
                      }}
                    >
                      {stripTags(c.name)} · {c.serverName} · Lv.{c.level}
                    </button>
                  ))}
                  <button className="link" onClick={() => setUnresolved((l) => l.filter((_, j) => j !== i))}>무시</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>랭킹 ({okRows.length}{roster.length !== okRows.length ? ` / ${roster.length}` : ''}명)</h3>
          <div className="filters">
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value)}>
              {COLUMNS.map((c) => <option key={c.key} value={c.key}>{c.label} 순</option>)}
            </select>
            <select value={serverFilter} onChange={(e) => setServerFilter(e.target.value)}>
              <option value="">모든 서버</option>
              {serverOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            <select value={classFilter} onChange={(e) => setClassFilter(e.target.value)}>
              <option value="">모든 직업</option>
              {classOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <button onClick={refreshAll} disabled={!roster.length || loadingKeys.size > 0}>
              {loadingKeys.size ? `불러오는 중 (${loadingKeys.size})` : '새로고침'}
            </button>
          </div>
        </div>

        {!roster.length ? (
          <p className="muted">아직 아무도 없어요. 위에서 캐릭터를 추가해 주세요.</p>
        ) : (
          <div className="table-wrap">
            <table className="rank-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th className="left">캐릭터</th>
                  {COLUMNS.map((c) => (
                    <th
                      key={c.key}
                      className={`sortable ${sortKey === c.key ? 'sorted' : ''}`}
                      onClick={() => setSortKey(c.key)}
                    >
                      {c.label}{sortKey === c.key ? ' ▼' : ''}
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {ranked.map((r, i) => (
                  <tr key={rosterKey(r)} className={r.pending || r.error ? 'dim' : ''}>
                    <td className="rank">{r.pending || r.error ? '—' : i + 1}</td>
                    <td className="left">
                      <button className="char-link" onClick={() => onOpen(r)}>
                        {r.image ? <img src={profileImageUrl(r.image)} alt="" loading="lazy" /> : <span className="ph" />}
                        <span>
                          <strong>{r.name}</strong>
                          <span className="muted">
                            {' '}{r.serverName}{r.className ? ` · ${r.className}` : ''}
                          </span>
                          {r.error && <div className="error-inline">불러오기 실패: {r.error}</div>}
                          {r.pending && <div className="muted">불러오는 중…</div>}
                        </span>
                      </button>
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className={`num ${sortKey === c.key ? 'sorted' : ''}`}>
                        {r.pending || r.error
                          ? ''
                          : c.key === 'daevanion'
                            ? `${r.daevanion}%`
                            : Number(r[c.key] ?? 0).toLocaleString()}
                      </td>
                    ))}
                    <td>
                      <button className="link" title="목록에서 빼기" onClick={() => remove(r)}>✕</button>
                    </td>
                  </tr>
                ))}
              </tbody>
              {okRows.length > 1 && (
                <tfoot>
                  <tr>
                    <td />
                    <td className="left muted">평균</td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className="num muted">
                        {c.key === 'daevanion'
                          ? `${avg(c.key).toFixed(1)}%`
                          : Math.round(avg(c.key)).toLocaleString()}
                      </td>
                    ))}
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
