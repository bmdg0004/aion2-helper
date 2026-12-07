import { useEffect, useMemo, useState } from 'react';
import {
  getServers,
  searchCharacters,
  getCharacterInfo,
  getCharacterEquipment,
  profileImageUrl,
  searchItems,
} from './api.js';
import { slotName, compareItems, summarize } from './gear.js';
import Ranking, { loadRoster, saveRoster, rosterKey } from './Ranking.jsx';
import PatternLab from './PatternLab.jsx';
import UpdateBanner from './UpdateBanner.jsx';

const RACE = { 1: '천족', 2: '마족' };

// 검색 결과 이름에 붙어오는 <strong> 강조를 HTML 주입 없이 렌더링
function Highlighted({ text = '' }) {
  const parts = text.split(/(<strong>.*?<\/strong>)/g).filter(Boolean);
  return (
    <>
      {parts.map((p, i) => {
        const m = p.match(/^<strong>(.*?)<\/strong>$/);
        return m ? <mark key={i}>{m[1]}</mark> : <span key={i}>{p.replace(/<[^>]+>/g, '')}</span>;
      })}
    </>
  );
}

const gradeClass = (g = '') => `grade grade-${g.toLowerCase()}`;

function Pager({ page, endPage, onPage }) {
  if (!endPage || endPage <= 1) return null;
  return (
    <div className="pager">
      <button disabled={page <= 1} onClick={() => onPage(page - 1)}>이전</button>
      <span>{page} / {endPage}</span>
      <button disabled={page >= endPage} onClick={() => onPage(page + 1)}>다음</button>
    </div>
  );
}

function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="error">요청 실패: {String(error.message || error)}</div>;
}

// ---------------- 캐릭터 검색 ----------------
function CharacterSearch({ servers, onOpen }) {
  const [keyword, setKeyword] = useState('');
  const [serverId, setServerId] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const run = async (p = 1) => {
    if (!keyword.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const r = await searchCharacters({ keyword: keyword.trim(), serverId, page: p, size: 30 });
      setResult(r);
      setPage(p);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };

  const grouped = useMemo(() => {
    const g = { 1: [], 2: [] };
    servers.forEach((s) => (g[s.raceId] ||= []).push(s));
    return g;
  }, [servers]);

  return (
    <section>
      <form
        className="searchbar"
        onSubmit={(e) => {
          e.preventDefault();
          run(1);
        }}
      >
        <select value={serverId} onChange={(e) => setServerId(e.target.value)}>
          <option value="">전체 서버</option>
          {Object.entries(grouped).map(([race, list]) => (
            <optgroup key={race} label={RACE[race] ?? race}>
              {list.map((s) => (
                <option key={s.serverId} value={s.serverId}>{s.serverName}</option>
              ))}
            </optgroup>
          ))}
        </select>
        <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="캐릭터 이름" />
        <button type="submit" disabled={loading}>{loading ? '검색 중…' : '검색'}</button>
      </form>

      <ErrorBox error={error} />

      {result && (
        <>
          <p className="muted">총 {result.pagination?.total?.toLocaleString() ?? 0}명</p>
          <ul className="char-grid">
            {(result.list ?? []).map((c) => (
              <li key={`${c.serverId}-${c.characterId}`}>
                <button className="char-card" onClick={() => onOpen(c)}>
                  <img src={profileImageUrl(c.profileImageUrl)} alt="" loading="lazy" />
                  <div>
                    <div className="name"><Highlighted text={c.name} /></div>
                    <div className="muted">{c.serverName} · {RACE[c.race] ?? ''} · Lv.{c.level}</div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
          <Pager page={page} endPage={result.pagination?.endPage} onPage={run} />
        </>
      )}
    </section>
  );
}

// 캐릭터 정보 + 장비를 함께 불러오는 훅 (target 이 없으면 아무것도 안 함)
function useCharacter(target) {
  const [state, setState] = useState({ info: null, equip: null, error: null });
  useEffect(() => {
    if (!target) return;
    let alive = true;
    setState({ info: null, equip: null, error: null });
    Promise.all([
      getCharacterInfo(target.characterId, target.serverId),
      getCharacterEquipment(target.characterId, target.serverId),
    ])
      .then(([info, equip]) => alive && setState({ info, equip, error: null }))
      .catch((error) => alive && setState({ info: null, equip: null, error }));
    return () => {
      alive = false;
    };
  }, [target?.characterId, target?.serverId]);
  return state;
}

const charKey = (c) => `${c.serverId}:${decodeURIComponent(c.characterId)}`;

// ---------------- 캐릭터 상세 ----------------
function CharacterDetail({ target, onBack, compare, onToggleCompare, roster, onToggleRoster }) {
  const { info, equip, error } = useCharacter(target);
  const p = info?.profile;
  const inCompare = compare.some((c) => charKey(c) === charKey(target));
  const full = !inCompare && compare.length >= 2;

  return (
    <section>
      <div className="detail-bar">
        <button className="link" onClick={onBack}>← 검색 결과로</button>
        {p && (
          <div className="row-actions">
          <button
            className={roster.some((c) => rosterKey(c) === rosterKey(target)) ? 'active' : ''}
            onClick={() =>
              onToggleRoster({
                characterId: target.characterId,
                serverId: target.serverId,
                name: p.characterName,
                serverName: p.serverName,
              })
            }
          >
            {roster.some((c) => rosterKey(c) === rosterKey(target)) ? '✓ 랭킹 목록에 있음 (빼기)' : '랭킹에 추가'}
          </button>
          <button
            className={inCompare ? 'active' : ''}
            disabled={full}
            title={full ? '비교함이 가득 찼어요 (최대 2명)' : ''}
            onClick={() =>
              onToggleCompare({
                characterId: target.characterId,
                serverId: target.serverId,
                name: p.characterName,
                serverName: p.serverName,
                className: p.className,
                level: p.characterLevel,
              })
            }
          >
            {inCompare ? '✓ 비교함에 담김 (빼기)' : `장비 비교에 담기 (${compare.length}/2)`}
          </button>
          </div>
        )}
      </div>
      <ErrorBox error={error} />
      {!info && !error && <p className="muted">불러오는 중…</p>}

      {p && (
        <div className="profile">
          <img src={profileImageUrl(p.profileImage)} alt="" />
          <div>
            <h2>{p.characterName} <small>Lv.{p.characterLevel}</small></h2>
            <div className="muted">
              {p.serverName} · {p.raceName} · {p.className} · {p.genderName}
              {p.regionName ? ` · ${p.regionName}` : ''}
            </div>
            <div className="badges">
              <span className="badge">전투력 {Number(p.combatPower ?? 0).toLocaleString()}</span>
              {p.titleName && <span className={gradeClass(p.titleGrade)}>{p.titleName}</span>}
            </div>
          </div>
        </div>
      )}

      {info && (
        <div className="panels">
          <Panel title="능력치">
            <table className="kv">
              <tbody>
                {(info.stat?.statList ?? []).map((s) => (
                  <tr key={s.type ?? s.name}>
                    <th>{s.name}</th>
                    <td>{Number(s.value ?? 0).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel title="장비">
            <ItemList list={equip?.equipment?.equipmentList} showSlot />
            {equip?.petwing && (
              <>
                <h4>펫 · 날개</h4>
                <ItemList
                  list={[
                    equip.petwing.pet && { ...equip.petwing.pet, slotPosName: '펫', extra: `Lv.${equip.petwing.pet.level}` },
                    equip.petwing.wing && { ...equip.petwing.wing, slotPosName: '날개' },
                  ].filter(Boolean)}
                  showSlot
                />
              </>
            )}
          </Panel>

          <Panel title={`스킬 (${equip?.skill?.skillList?.length ?? 0})`}>
            <ul className="skills">
              {(equip?.skill?.skillList ?? []).map((s) => (
                <li key={s.id} className={s.acquired ? '' : 'dim'} title={`${s.category} · 필요 Lv.${s.needLevel}`}>
                  <img src={s.icon} alt="" loading="lazy" />
                  <span>{s.name}</span>
                  <small>Lv.{s.skillLevel}{s.equip ? ' · 장착' : ''}</small>
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="데바니온">
            <table className="kv">
              <tbody>
                {(info.daevanion?.boardList ?? []).map((b) => (
                  <tr key={b.id}>
                    <th><img className="ico" src={b.icon} alt="" /> {b.name}</th>
                    <td>{b.openNodeCount}/{b.totalNodeCount} ({b.openPercent}%)</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Panel>

          <Panel title={`칭호 (${info.title?.ownedCount ?? 0}/${info.title?.totalCount ?? 0})`}>
            <ul className="plain">
              {(info.title?.titleList ?? []).map((t) => (
                <li key={t.id}>
                  <span className={gradeClass(t.grade)}>{t.name}</span>{' '}
                  <span className="muted">{t.equipCategory} · {(t.equipStatList ?? []).map((s) => s.desc).join(', ')}</span>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
    </section>
  );
}

function Panel({ title, children }) {
  return (
    <div className="panel">
      <h3>{title}</h3>
      {children}
    </div>
  );
}

function ItemList({ list = [], showSlot }) {
  if (!list?.length) return <p className="muted">없음</p>;
  return (
    <ul className="items">
      {list.map((it, i) => (
        <li key={`${it.id}-${i}`}>
          <img src={it.icon} alt="" loading="lazy" />
          <div>
            <span className={gradeClass(it.grade)}>
              {it.enchantLevel ? `+${it.enchantLevel} ` : ''}{it.name}
            </span>
            {it.exceedLevel ? <small> 돌파 {it.exceedLevel}</small> : null}
            {(showSlot || it.extra) && (
              <div className="muted">{[showSlot && it.slotPosName, it.extra].filter(Boolean).join(' · ')}</div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

// ---------------- 장비 비교 ----------------
function ItemCell({ it, side, result }) {
  if (!it) return <td className={`cell ${side} empty`}>—</td>;
  const cls = result > 0 ? 'better' : result < 0 ? 'worse' : '';
  return (
    <td className={`cell ${side} ${cls}`}>
      <div className="cell-inner">
        <img src={it.icon} alt="" loading="lazy" />
        <div>
          <div className={gradeClass(it.grade)}>
            {it.enchantLevel ? `+${it.enchantLevel} ` : ''}{it.name}
          </div>
          {it.exceedLevel ? <small className="muted">돌파 {it.exceedLevel}</small> : null}
        </div>
      </div>
    </td>
  );
}

function SummaryRow({ label, a, b }) {
  const diff = a != null && b != null ? a - b : null;
  return (
    <tr>
      <td className={`num ${diff > 0 ? 'better' : diff < 0 ? 'worse' : ''}`}>{a == null ? '—' : a.toLocaleString()}</td>
      <th>
        {label}
        {diff ? <div className="muted">{diff > 0 ? '◀' : ''} {Math.abs(diff).toLocaleString()} 차이 {diff < 0 ? '▶' : ''}</div> : null}
      </th>
      <td className={`num ${diff < 0 ? 'better' : diff > 0 ? 'worse' : ''}`}>{b == null ? '—' : b.toLocaleString()}</td>
    </tr>
  );
}

function GearCompare({ compare, onRemove, onGoSearch }) {
  const A = useCharacter(compare[0]);
  const B = useCharacter(compare[1]);
  const [onlyDiff, setOnlyDiff] = useState(false);

  const rows = useMemo(() => {
    const la = A.equip?.equipment?.equipmentList ?? [];
    const lb = B.equip?.equipment?.equipmentList ?? [];
    const bySlot = new Map();
    for (const it of la) bySlot.set(it.slotPosName, { slotPos: it.slotPos, a: it });
    for (const it of lb) {
      const row = bySlot.get(it.slotPosName) ?? { slotPos: it.slotPos };
      row.b = it;
      bySlot.set(it.slotPosName, row);
    }
    return [...bySlot.entries()]
      .map(([slot, r]) => ({ slot, ...r, result: compareItems(r.a, r.b) }))
      .sort((x, y) => x.slotPos - y.slotPos);
  }, [A.equip, B.equip]);

  const tray = (
    <div className="tray">
      {[0, 1].map((i) => {
        const c = compare[i];
        return (
          <div key={i} className={`tray-slot ${c ? '' : 'empty'}`}>
            {c ? (
              <>
                <div>
                  <strong>{c.name}</strong>
                  <div className="muted">{c.serverName} · {c.className} · Lv.{c.level}</div>
                </div>
                <button onClick={() => onRemove(c)}>빼기</button>
              </>
            ) : (
              <span className="muted">
                비어 있음 — <button className="link" onClick={onGoSearch}>캐릭터 검색</button>에서 상세를 열고 “장비 비교에 담기”
              </span>
            )}
          </div>
        );
      })}
    </div>
  );

  if (compare.length < 2) return <section>{tray}</section>;

  const loading = !A.equip || !B.equip;
  const sa = summarize(A.info, A.equip);
  const sb = summarize(B.info, B.equip);
  const wins = rows.reduce((n, r) => n + (r.result > 0 ? 1 : 0), 0);
  const losses = rows.reduce((n, r) => n + (r.result < 0 ? 1 : 0), 0);
  const shown = onlyDiff ? rows.filter((r) => r.result !== 0 || r.a?.name !== r.b?.name) : rows;

  return (
    <section>
      {tray}
      <ErrorBox error={A.error || B.error} />
      {loading && !A.error && !B.error && <p className="muted">불러오는 중…</p>}
      {!loading && (
        <>
          <div className="panel">
            <h3>요약</h3>
            <table className="compare summary">
              <thead>
                <tr>
                  <th className="num">{compare[0].name}</th>
                  <th />
                  <th className="num">{compare[1].name}</th>
                </tr>
              </thead>
              <tbody>
                <SummaryRow label="전투력" a={sa.combatPower} b={sb.combatPower} />
                <SummaryRow label="아이템레벨" a={sa.itemLevel} b={sb.itemLevel} />
                <SummaryRow label="강화 합계" a={sa.enchantSum} b={sb.enchantSum} />
                <SummaryRow label="돌파 합계" a={sa.exceedSum} b={sb.exceedSum} />
                <SummaryRow label="우세 부위" a={wins} b={losses} />
              </tbody>
            </table>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3>부위별 비교</h3>
              <label className="muted">
                <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} /> 차이 나는 부위만
              </label>
            </div>
            <p className="muted small-note">등급 → 강화 → 돌파 순으로 비교해요. 룬처럼 등급 순서를 알 수 없는 건 강화·돌파만 봐요.</p>
            <table className="compare">
              <tbody>
                {shown.map((r) => (
                  <tr key={r.slot}>
                    <ItemCell it={r.a} side="left" result={r.result} />
                    <th className="slot">
                      {slotName(r.slot)}
                      <div className="verdict">{r.result > 0 ? '◀' : r.result < 0 ? '▶' : '='}</div>
                    </th>
                    <ItemCell it={r.b} side="right" result={-r.result} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

// ---------------- 아이템 검색 ----------------
function ItemSearch() {
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const run = async (p = 1) => {
    setLoading(true);
    setError(null);
    try {
      setResult(await searchItems({ searchKeyword: keyword.trim(), page: p, size: 30 }));
      setPage(p);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section>
      <form
        className="searchbar"
        onSubmit={(e) => {
          e.preventDefault();
          run(1);
        }}
      >
        <input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="아이템 이름 (비우면 전체)" />
        <button type="submit" disabled={loading}>{loading ? '검색 중…' : '검색'}</button>
      </form>
      <ErrorBox error={error} />
      {result && (
        <>
          <p className="muted">총 {result.pagination?.total?.toLocaleString() ?? 0}개</p>
          <ul className="item-grid">
            {(result.contents ?? []).map((it) => (
              <li key={it.id} className="panel">
                <div className="item-head">
                  <img src={it.image} alt="" loading="lazy" />
                  <div>
                    <div className={gradeClass(it.grade)}>{it.name}</div>
                    <div className="muted">{it.categoryName} · {it.tradable ? '거래 가능' : '거래 불가'}</div>
                  </div>
                </div>
                <ul className="plain small">
                  {(it.options ?? []).map((o, i) => <li key={i}>{o}</li>)}
                </ul>
              </li>
            ))}
          </ul>
          <Pager page={page} endPage={result.pagination?.lastPage} onPage={run} />
        </>
      )}
    </section>
  );
}

// ---------------- 앱 ----------------
export default function App() {
  const [tab, setTab] = useState('char');
  const [servers, setServers] = useState([]);
  const [openChar, setOpenChar] = useState(null);
  const [error, setError] = useState(null);
  const [compare, setCompare] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('aion2-compare') || '[]').slice(0, 2);
    } catch {
      return [];
    }
  });

  const [roster, setRoster] = useState(loadRoster);

  useEffect(() => {
    getServers().then(setServers).catch(setError);
  }, []);

  useEffect(() => saveRoster(roster), [roster]);

  const toggleRoster = (c) =>
    setRoster((list) =>
      list.some((x) => rosterKey(x) === rosterKey(c))
        ? list.filter((x) => rosterKey(x) !== rosterKey(c))
        : [...list, c],
    );

  const openCharacter = (c) => {
    setOpenChar(c);
    setTab('char');
  };

  useEffect(() => {
    try {
      localStorage.setItem('aion2-compare', JSON.stringify(compare));
    } catch {
      /* 저장 실패는 무시 */
    }
  }, [compare]);

  const toggleCompare = (c) =>
    setCompare((list) =>
      list.some((x) => charKey(x) === charKey(c))
        ? list.filter((x) => charKey(x) !== charKey(c))
        : list.length >= 2
          ? list
          : [...list, c],
    );

  return (
    <div className="app">
      <header>
        <h1>아이온2 헬퍼</h1>
        <UpdateBanner />
        <nav>
          <button className={tab === 'char' ? 'active' : ''} onClick={() => setTab('char')}>캐릭터</button>
          <button className={tab === 'rank' ? 'active' : ''} onClick={() => setTab('rank')}>
            랭킹{roster.length ? ` (${roster.length})` : ''}
          </button>
          <button className={tab === 'compare' ? 'active' : ''} onClick={() => setTab('compare')}>
            장비 비교{compare.length ? ` (${compare.length})` : ''}
          </button>
          <button className={tab === 'item' ? 'active' : ''} onClick={() => setTab('item')}>아이템 사전</button>
          <button className={tab === 'pattern' ? 'active' : ''} onClick={() => setTab('pattern')}>보스 패턴</button>
        </nav>
      </header>
      <ErrorBox error={error} />
      <main>
        {tab === 'char' && (
          <>
            <div hidden={!!openChar}>
              <CharacterSearch servers={servers} onOpen={setOpenChar} />
            </div>
            {openChar && (
              <CharacterDetail
                target={openChar}
                onBack={() => setOpenChar(null)}
                compare={compare}
                onToggleCompare={toggleCompare}
                roster={roster}
                onToggleRoster={toggleRoster}
              />
            )}
          </>
        )}
        {tab === 'rank' && (
          <Ranking servers={servers} roster={roster} setRoster={setRoster} onOpen={openCharacter} />
        )}
        {tab === 'compare' && (
          <GearCompare compare={compare} onRemove={toggleCompare} onGoSearch={() => setTab('char')} />
        )}
        {tab === 'item' && <ItemSearch />}
        {/* 영상을 열어둔 채 탭을 오가도 유지되도록 숨기기만 한다 */}
        <div hidden={tab !== 'pattern'}>
          <PatternLab active={tab === 'pattern'} />
        </div>
      </main>
      <footer className="muted">데이터 출처: aion2.plaync.com (비공식 엔드포인트, 변경될 수 있음)</footer>
    </div>
  );
}
