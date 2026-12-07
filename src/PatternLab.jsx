import { useEffect, useMemo, useRef, useState } from 'react';
import { captureTemplate, scanVideo } from './patternMatch.js';
import { cleanEvents, analyze, fmtTime, fmtBytes } from './patternStats.js';
import {
  listBosses, putBoss, deleteBoss, listRecordings, putRecording, getVideo,
  saveRecordingWithVideo, deleteRecording, storageEstimate, requestPersist,
} from './patternDb.js';
import { canRecord, startScreenRecording } from './recorder.js';

const PALETTE = ['#ff6b6b', '#ffd84d', '#5fd38d', '#6aa8ff', '#c27dff', '#4fd1c5', '#ffb347', '#f78fb3', '#a0aec0'];
const OLD_SESSION_KEY = 'aion2-pattern-session'; // 예전 버전(보스 하나만) 저장 위치
const LAST_BOSS_KEY = 'aion2-pattern-last-boss';
const DEFAULT_SETTINGS = { step: 0.5, threshold: 0.8, mergeWindow: 3 };
const uid = () => Math.random().toString(36).slice(2, 10);

// 설치판(Electron)에서만 있는 기능: 전역 단축키, 창 고르기
const desktop = typeof window !== 'undefined' ? window.aion2Desktop : undefined;

// 녹화 중 단축키 (게임 키와 겹치지 않게 조합키만)
const HOTKEY_MOD_KEY = 'aion2-hotkey-mod';
const HOTKEY_BEEP_KEY = 'aion2-hotkey-beep';
const MODS = {
  'Ctrl+Alt': { accel: 'Control+Alt', test: (e) => e.ctrlKey && e.altKey && !e.shiftKey },
  'Ctrl+Shift': { accel: 'Control+Shift', test: (e) => e.ctrlKey && e.shiftKey && !e.altKey },
  'Alt+Shift': { accel: 'Alt+Shift', test: (e) => e.altKey && e.shiftKey && !e.ctrlKey },
};
const loadMod = () => {
  const m = localStorage.getItem(HOTKEY_MOD_KEY);
  return MODS[m] ? m : 'Ctrl+Alt';
};

// 게임 화면을 보고 있어도 눌린 걸 알 수 있게 짧은 소리
let audioCtx;
function beep(freq) {
  try {
    audioCtx ??= new AudioContext();
    audioCtx.resume();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.12, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    o.connect(g).connect(audioCtx.destination);
    o.start(t);
    o.stop(t + 0.16);
  } catch {
    /* 소리는 없어도 된다 */
  }
}

const newPattern = (i) => ({ id: uid(), name: `패턴 ${i + 1}`, color: PALETTE[i % PALETTE.length], rect: null, template: null });
const newBoss = (name = '새 보스') => ({
  id: uid(),
  name,
  patterns: [newPattern(0), newPattern(1)],
  settings: { ...DEFAULT_SETTINGS },
  createdAt: Date.now(),
});
const stamp = (d = new Date()) =>
  `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// 예전 버전에서 쓰던 기록(보스 하나, 영상 없음)을 보스 목록으로 옮긴다
async function migrateOldSession() {
  let old;
  try {
    old = JSON.parse(localStorage.getItem(OLD_SESSION_KEY) || 'null');
  } catch {
    old = null;
  }
  if (!old?.patterns) return null;
  const boss = { ...newBoss(old.bossName || '보스 1'), patterns: old.patterns, settings: { ...DEFAULT_SETTINGS, ...old.settings } };
  await putBoss(boss);
  if (old.events?.length) {
    await putRecording({
      id: uid(), bossId: boss.id, name: '이전 기록 (영상 없음)', createdAt: Date.now(),
      duration: null, size: 0, mime: '', events: old.events, fightStart: old.fightStart ?? 0, hasVideo: false,
    });
  }
  localStorage.removeItem(OLD_SESSION_KEY);
  return boss;
}

export default function PatternLab({ active }) {
  const [bosses, setBosses] = useState([]);
  const [bossId, setBossId] = useState(null);
  const [recs, setRecs] = useState([]);
  const [recId, setRecId] = useState(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [videoState, setVideoState] = useState('none'); // none | loading | ready | missing
  const [scope, setScope] = useState('rec'); // 분석 범위: rec(이 녹화본) | boss(보스 전체)
  const [selecting, setSelecting] = useState(null);
  const [drag, setDrag] = useState(null);
  const [scan, setScan] = useState(null); // { progress, label }
  const [message, setMessage] = useState('');
  const [now, setNow] = useState(0);
  const [recording, setRecording] = useState(null); // { ctrl, bossId, bossName, size, elapsed }
  const [bitrate, setBitrate] = useState(5_000_000);
  const [storage, setStorage] = useState(null);
  const [hotMod, setHotMod] = useState(loadMod);
  const [beepOn, setBeepOn] = useState(() => localStorage.getItem(HOTKEY_BEEP_KEY) !== '0');
  const [picker, setPicker] = useState(null); // 설치판 창 고르기 { sources, resolve }

  const videoRef = useRef(null);
  const overlayRef = useRef(null);
  const abortRef = useRef(null);
  const importRef = useRef(null);
  const videoFileRef = useRef(null);
  const bossIdRef = useRef(null);
  bossIdRef.current = bossId;
  const bossesRef = useRef(bosses);
  bossesRef.current = bosses;
  const liveRef = useRef(null); // 녹화 중 단축키로 찍은 표시 { startedAt, bossId, events, fightStart }
  const beepRef = useRef(beepOn);
  beepRef.current = beepOn;

  const boss = bosses.find((b) => b.id === bossId) ?? null;
  const rec = recs.find((r) => r.id === recId) ?? null;
  const patterns = boss?.patterns ?? [];
  const settings = boss?.settings ?? DEFAULT_SETTINGS;
  const fightStart = rec?.fightStart ?? 0;

  const refreshStorage = () => storageEstimate().then(setStorage);

  // ---------- 처음 불러오기 ----------
  useEffect(() => {
    (async () => {
      try {
        let list = await listBosses();
        if (!list.length) {
          const migrated = await migrateOldSession();
          if (!migrated) await putBoss(newBoss());
          list = await listBosses();
        }
        setBosses(list);
        const last = localStorage.getItem(LAST_BOSS_KEY);
        setBossId(list.some((b) => b.id === last) ? last : list[0].id);
      } catch (e) {
        setMessage(`저장소를 열지 못했어요: ${e.message}`);
      }
      refreshStorage();
    })();
  }, []);

  // 보스를 바꾸면 그 보스의 녹화본 목록
  useEffect(() => {
    if (!bossId) return;
    try {
      localStorage.setItem(LAST_BOSS_KEY, bossId);
    } catch {
      /* 무시 */
    }
    setSelecting(null);
    listRecordings(bossId).then((list) => {
      setRecs(list);
      setRecId(list.find((r) => r.hasVideo)?.id ?? list[0]?.id ?? null);
    });
  }, [bossId]);

  // 녹화본을 바꾸면 영상 불러오기
  useEffect(() => {
    let alive = true;
    setNow(0);
    setVideoUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return '';
    });
    if (!recId) return setVideoState('none');
    const r = recs.find((x) => x.id === recId);
    if (!r?.hasVideo) return setVideoState('missing');
    setVideoState('loading');
    getVideo(recId).then((blob) => {
      if (!alive) return;
      if (!blob) return setVideoState('missing');
      setVideoUrl(URL.createObjectURL(blob));
      setVideoState('ready');
    });
    return () => {
      alive = false;
    };
  }, [recId]);

  // ---------- 저장 도우미 ----------
  const updateBoss = (fn) =>
    setBosses((list) =>
      list.map((b) => {
        if (b.id !== bossIdRef.current) return b;
        const nb = { ...b, ...fn(b) };
        putBoss(nb).catch((e) => setMessage(e.message));
        return nb;
      }),
    );

  const updateRec = (id, fn) =>
    setRecs((list) =>
      list.map((r) => {
        if (r.id !== id) return r;
        const nr = { ...r, ...fn(r) };
        putRecording(nr).catch((e) => setMessage(e.message));
        return nr;
      }),
    );

  // ---------- 보스 ----------
  const addBoss = async () => {
    const b = newBoss(`보스 ${bosses.length + 1}`);
    await putBoss(b);
    setBosses((l) => [...l, b]);
    setBossId(b.id);
  };

  const removeBoss = async () => {
    if (!boss) return;
    if (!confirm(`"${boss.name}"와 녹화본 ${recs.length}개를 모두 지울까요? 되돌릴 수 없어요.`)) return;
    await deleteBoss(boss.id);
    let rest = bosses.filter((b) => b.id !== boss.id);
    if (!rest.length) {
      const b = newBoss();
      await putBoss(b);
      rest = [b];
    }
    setBosses(rest);
    setBossId(rest[0].id);
    refreshStorage();
  };

  // ---------- 녹화 / 가져오기 ----------
  const storeVideo = async (targetBossId, blob, { name, duration, events = [], fightStart = 0 }) => {
    const r = {
      id: uid(), bossId: targetBossId, name, createdAt: Date.now(), duration: duration ?? null,
      size: blob.size, mime: blob.type, events, fightStart, hasVideo: true,
    };
    await requestPersist();
    await saveRecordingWithVideo(r, blob);
    if (bossIdRef.current === targetBossId) {
      setRecs((l) => [r, ...l]);
      setRecId(r.id);
    }
    refreshStorage();
    return r;
  };

  // 설치판: 녹화할 창을 앱 안에서 고른다
  const pickSource = async () => {
    const sources = await desktop.listSources();
    const id = await new Promise((resolve) => setPicker({ sources, resolve }));
    setPicker(null);
    if (id) await desktop.chooseSource(id);
    return id;
  };

  const startRec = async () => {
    if (!boss || recording) return;
    setMessage('');
    if (beepOn) beep(0); // 클릭한 김에 소리 장치를 깨워 둔다 (게임 중에는 클릭이 없으니)
    try {
      const ctrl = await startScreenRecording({
        bitrate,
        onSize: (size) => setRecording((r) => (r ? { ...r, size } : r)),
        pickSource: desktop ? pickSource : undefined,
      });
      const target = { id: boss.id, name: boss.name };
      liveRef.current = { startedAt: ctrl.startedAt, bossId: target.id, events: [], fightStart: 0 };
      setRecording({ ctrl, bossId: target.id, bossName: target.name, size: 0, elapsed: 0, marks: [], fightStart: null });
      ctrl.finished.then(async ({ blob, duration }) => {
        const live = liveRef.current;
        liveRef.current = null;
        setRecording(null);
        if (!blob.size) return setMessage('녹화된 내용이 없어요.');
        try {
          await storeVideo(target.id, blob, {
            name: `${target.name} ${stamp()}`, duration, events: live?.events ?? [], fightStart: live?.fightStart ?? 0,
          });
          const n = live?.events.length ?? 0;
          setMessage(`"${target.name}"에 녹화본을 저장했어요 (${fmtTime(duration)}, ${fmtBytes(blob.size)}${n ? `, 단축키 표시 ${n}개` : ''}).`);
        } catch (e) {
          setMessage(`녹화본 저장 실패: ${e.message}`);
        }
      });
    } catch (e) {
      setMessage(e.message);
    }
  };

  useEffect(() => {
    if (!recording) return;
    const iv = setInterval(
      () => setRecording((r) => (r ? { ...r, elapsed: (performance.now() - r.ctrl.startedAt) / 1000 } : r)),
      500,
    );
    return () => clearInterval(iv);
  }, [!!recording]);

  // ---------- 녹화 중 단축키 ----------
  const markLive = (i) => {
    const L = liveRef.current;
    if (!L) return;
    const t = (performance.now() - L.startedAt) / 1000;
    if (i === 'start') {
      L.fightStart = t;
      if (beepRef.current) beep(330);
      setRecording((r) => (r ? { ...r, fightStart: t } : r));
      return;
    }
    const p = bossesRef.current.find((b) => b.id === L.bossId)?.patterns[i];
    if (!p) return;
    const ev = { id: uid(), pid: p.id, t, source: 'live' };
    L.events.push(ev);
    if (beepRef.current) beep(600 + i * 60);
    setRecording((r) => (r ? { ...r, marks: [...r.marks, ev] } : r));
  };

  useEffect(() => {
    if (!recording) return;
    const mod = MODS[hotMod];
    // 0~8번 = 패턴 1~9, 9번 = 전투 시작(0 키)
    const handle = (i) => markLive(i === 9 ? 'start' : i);
    if (desktop) {
      // 설치판: 게임 창이 앞에 있어도 먹는 전역 단축키 (녹화 중에만 잡는다)
      const accels = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => `${mod.accel}+${d}`);
      desktop.setHotkeys(accels).then((failed) => {
        if (failed?.length) setMessage(`다른 프로그램이 이미 쓰고 있어서 못 잡은 단축키: ${failed.join(', ')} — 조합키를 바꿔 보세요.`);
      });
      const off = desktop.onHotkey(handle);
      return () => {
        off();
        desktop.clearHotkeys();
      };
    }
    // 브라우저판: 이 탭이 앞에 있을 때만 먹는다
    const onKey = (e) => {
      if (!mod.test(e)) return;
      const m = e.code.match(/^(?:Digit|Numpad)(\d)$/);
      if (!m) return;
      e.preventDefault();
      const d = Number(m[1]);
      handle(d === 0 ? 9 : d - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [!!recording, hotMod]);

  const importVideo = async (file) => {
    if (!file || !boss) return;
    try {
      await storeVideo(boss.id, file, { name: file.name.replace(/\.[^.]+$/, '') });
      setMessage(`"${file.name}"을 ${boss.name}에 넣었어요.`);
    } catch (e) {
      setMessage(`가져오기 실패: ${e.message}`);
    }
  };

  // ---------- 녹화본 ----------
  const renameRec = (r) => {
    const name = prompt('녹화본 이름', r.name);
    if (name?.trim()) updateRec(r.id, () => ({ name: name.trim() }));
  };

  const downloadRec = async (r) => {
    const blob = await getVideo(r.id);
    if (!blob) return setMessage('이 녹화본에는 영상이 없어요.');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${r.name}.${(r.mime || blob.type).includes('mp4') ? 'mp4' : 'webm'}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const removeRec = async (r) => {
    if (!confirm(`녹화본 "${r.name}"을 지울까요? 영상과 표시한 기록이 함께 지워지고 되돌릴 수 없어요.`)) return;
    await deleteRecording(r.id);
    setRecs((l) => l.filter((x) => x.id !== r.id));
    if (recId === r.id) setRecId(recs.find((x) => x.id !== r.id)?.id ?? null);
    refreshStorage();
  };

  // ---------- 재생 ----------
  const seekTo = (t) => {
    const v = videoRef.current;
    if (v) v.currentTime = Math.max(0, t);
  };

  // 브라우저 녹화(webm)는 길이 정보가 없어서 끝까지 한 번 이동해 길이를 확정한다
  const onLoadedMetadata = (e) => {
    const v = e.currentTarget;
    const finish = () => {
      if (rec && Number.isFinite(v.duration) && !rec.duration) updateRec(rec.id, () => ({ duration: v.duration }));
      setNow(v.currentTime);
    };
    if (Number.isFinite(v.duration)) return finish();
    v.addEventListener(
      'seeked',
      () => {
        v.currentTime = 0;
        finish();
      },
      { once: true },
    );
    v.currentTime = 1e9;
  };

  // ---------- 직접 표시 ----------
  const tag = (pid) => {
    const v = videoRef.current;
    if (!v || videoState !== 'ready' || !rec) return;
    updateRec(rec.id, (r) => ({ events: [...r.events, { id: uid(), pid, t: v.currentTime, source: 'manual' }] }));
  };
  const setStart = () => {
    const v = videoRef.current;
    if (v && rec && videoState === 'ready') updateRec(rec.id, () => ({ fightStart: v.currentTime }));
  };

  useEffect(() => {
    if (!active) return;
    const onKey = (e) => {
      const tagName = e.target?.tagName;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tagName) || e.ctrlKey || e.metaKey || e.altKey) return;
      const v = videoRef.current;
      if (!v || videoState !== 'ready') return;
      if (/^[1-9]$/.test(e.key)) {
        const p = patterns[Number(e.key) - 1];
        if (p) {
          e.preventDefault();
          tag(p.id);
        }
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        setStart();
      } else if (e.key === ' ' && tagName !== 'VIDEO' && tagName !== 'BUTTON') {
        e.preventDefault();
        v.paused ? v.play() : v.pause();
      } else if (e.key === 'ArrowLeft' && tagName !== 'VIDEO') {
        e.preventDefault();
        seekTo(v.currentTime - 2);
      } else if (e.key === 'ArrowRight' && tagName !== 'VIDEO') {
        e.preventDefault();
        seekTo(v.currentTime + 2);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, patterns, videoState, rec?.id]);

  // ---------- 기준 장면 지정 ----------
  const pointer = (e) => {
    const r = overlayRef.current.getBoundingClientRect();
    return { x: Math.min(Math.max(0, e.clientX - r.left), r.width), y: Math.min(Math.max(0, e.clientY - r.top), r.height) };
  };
  const onDown = (e) => {
    if (!selecting) return;
    const p = pointer(e);
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const onMove = (e) => drag && setDrag((d) => ({ ...d, ...(() => { const p = pointer(e); return { x1: p.x, y1: p.y }; })() }));
  const onUp = () => {
    if (!drag || !selecting) return;
    const v = videoRef.current;
    const k = v.videoWidth / v.clientWidth;
    const rect = {
      x: Math.round(Math.min(drag.x0, drag.x1) * k),
      y: Math.round(Math.min(drag.y0, drag.y1) * k),
      w: Math.round(Math.abs(drag.x1 - drag.x0) * k),
      h: Math.round(Math.abs(drag.y1 - drag.y0) * k),
    };
    setDrag(null);
    if (rect.w < 8 || rect.h < 8) return setMessage('영역이 너무 작아요. 시전바 글자나 아이콘을 넉넉히 드래그해 주세요.');
    const template = captureTemplate(v, rect);
    if (template.std < 4) return setMessage('고른 영역이 거의 단색이라 구분이 안 돼요. 글자나 무늬가 있는 부분을 골라 주세요.');
    const pid = selecting;
    updateBoss((b) => ({
      patterns: b.patterns.map((p) =>
        p.id === pid ? { ...p, rect, template, templateAt: v.currentTime, templateFrom: rec?.name, videoSize: [v.videoWidth, v.videoHeight] } : p,
      ),
    }));
    setSelecting(null);
    setMessage('');
  };

  useEffect(() => {
    const v = videoRef.current, c = overlayRef.current;
    if (!v || !c) return;
    const draw = () => {
      c.width = v.clientWidth;
      c.height = v.clientHeight;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, c.width, c.height);
      if (!v.videoWidth) return;
      const k = v.clientWidth / v.videoWidth;
      patterns.forEach((p) => {
        if (!p.rect) return;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2;
        ctx.strokeRect(p.rect.x * k, p.rect.y * k, p.rect.w * k, p.rect.h * k);
        ctx.fillStyle = p.color;
        ctx.font = '12px sans-serif';
        ctx.fillText(p.name, p.rect.x * k, Math.max(12, p.rect.y * k - 4));
      });
      if (drag) {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = '#fff';
        ctx.strokeRect(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(v);
    v.addEventListener('loadeddata', draw);
    return () => {
      ro.disconnect();
      v.removeEventListener('loadeddata', draw);
    };
  }, [patterns, drag, videoUrl]);

  // ---------- 자동 찾기 ----------
  const ready = patterns.filter((p) => p.template);

  const scanOne = async (r, url, signal, label) => {
    const found = await scanVideo(url, ready, {
      ...settings,
      signal,
      onProgress: (progress) => setScan({ progress, label }),
    });
    const ids = new Set(ready.map((p) => p.id));
    updateRec(r.id, (cur) => ({
      events: [...cur.events.filter((e) => !(e.source === 'auto' && ids.has(e.pid))), ...found.map((e) => ({ ...e, id: uid() }))],
    }));
    return found.length;
  };

  const runScan = async (all) => {
    if (!ready.length) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setMessage('');
    const targets = all ? recs.filter((r) => r.hasVideo) : rec && videoUrl ? [rec] : [];
    let total = 0, doneCount = 0;
    try {
      for (const [i, r] of targets.entries()) {
        if (ctrl.signal.aborted) break;
        const label = all ? `${i + 1}/${targets.length} ${r.name}` : r.name;
        setScan({ progress: 0, label });
        if (r.id === rec?.id && videoUrl) {
          total += await scanOne(r, videoUrl, ctrl.signal, label);
        } else {
          const blob = await getVideo(r.id);
          if (!blob) continue;
          const url = URL.createObjectURL(blob);
          try {
            total += await scanOne(r, url, ctrl.signal, label);
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        doneCount++;
      }
      setMessage(`${ctrl.signal.aborted ? '중단했어요. ' : ''}녹화본 ${doneCount}개에서 ${total}번 찾았어요.`);
    } catch (e) {
      setMessage(String(e.message || e));
    } finally {
      setScan(null);
      abortRef.current = null;
    }
  };

  // ---------- 패턴 ----------
  const addPattern = () => updateBoss((b) => (b.patterns.length >= 9 ? {} : { patterns: [...b.patterns, newPattern(b.patterns.length)] }));
  const renamePattern = (id, name) => updateBoss((b) => ({ patterns: b.patterns.map((p) => (p.id === id ? { ...p, name } : p)) }));
  const clearTemplate = (id) => updateBoss((b) => ({ patterns: b.patterns.map((p) => (p.id === id ? { ...p, rect: null, template: null } : p)) }));
  const removePattern = (id) => {
    const p = patterns.find((x) => x.id === id);
    const n = recs.reduce((s, r) => s + r.events.filter((e) => e.pid === id).length, 0);
    if (n && !confirm(`"${p?.name}"을 지우면 모든 녹화본에서 이 패턴 기록 ${n}개도 지워져요. 계속할까요?`)) return;
    updateBoss((b) => ({ patterns: b.patterns.filter((x) => x.id !== id) }));
    recs.forEach((r) => r.events.some((e) => e.pid === id) && updateRec(r.id, (cur) => ({ events: cur.events.filter((e) => e.pid !== id) })));
  };

  // ---------- 내보내기 / 불러오기 (영상 제외) ----------
  const exportJson = () => {
    if (!boss) return;
    const data = { version: 2, boss, recordings: recs.map((r) => ({ ...r, hasVideo: false })) };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${boss.name || '보스패턴'}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  const importJson = async (file) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      // version 2: { boss, recordings } / 예전 버전: { bossName, patterns, events, fightStart, settings }
      const src = data.version === 2 ? data.boss : { name: data.bossName, patterns: data.patterns, settings: data.settings };
      if (!Array.isArray(src?.patterns)) throw new Error('보스 패턴 파일이 아니에요');
      const b = { ...newBoss(src.name || file.name.replace(/\.json$/i, '')), patterns: src.patterns, settings: { ...DEFAULT_SETTINGS, ...src.settings } };
      await putBoss(b);
      const oldRecs = data.version === 2 ? data.recordings ?? [] : data.events?.length ? [{ name: '가져온 기록', events: data.events, fightStart: data.fightStart }] : [];
      for (const r of oldRecs) {
        await putRecording({
          id: uid(), bossId: b.id, name: r.name || '가져온 기록', createdAt: r.createdAt ?? Date.now(),
          duration: r.duration ?? null, size: 0, mime: '', events: r.events ?? [], fightStart: r.fightStart ?? 0, hasVideo: false,
        });
      }
      setBosses((l) => [...l, b]);
      setBossId(b.id);
      setMessage(`"${b.name}"을 새 보스로 불러왔어요 (기록 ${oldRecs.length}개, 영상은 포함되지 않아요).`);
    } catch (e) {
      setMessage(`불러오기 실패: ${e.message}`);
    }
  };

  // ---------- 분석 ----------
  const clean = useMemo(() => cleanEvents(rec?.events, fightStart), [rec?.events, fightStart]);
  const allLists = useMemo(() => recs.map((r) => ({ rec: r, events: cleanEvents(r.events, r.fightStart) })), [recs]);
  const recResult = useMemo(() => analyze([clean], patterns), [clean, patterns]);
  const bossResult = useMemo(() => analyze(allLists.map((l) => l.events), patterns), [allLists, patterns]);
  const result = scope === 'boss' ? bossResult : recResult;
  const pById = useMemo(() => new Map(patterns.map((p) => [p.id, p])), [patterns]);

  const recSpan = Math.max(recResult.end, Number.isFinite(rec?.duration) ? rec.duration - fightStart : 0, 10);
  const bossSpan = Math.max(bossResult.end, 10);

  // 재생 위치 기준 "다음에 올 패턴" — 예측은 보스의 모든 녹화본을 합친 통계로
  const upcoming = useMemo(() => {
    const rel = now - fightStart;
    const last = [...clean].reverse().find((e) => e.rel <= rel);
    if (!last) return null;
    const opt = bossResult.next.find((n) => n.pattern.id === last.pid)?.options[0];
    return { last, opt };
  }, [now, clean, bossResult, fightStart]);

  if (!boss) {
    return (
      <section className="pattern-lab">
        {message ? <div className="notice">{message}</div> : <p className="muted">불러오는 중…</p>}
      </section>
    );
  }

  const recPatterns = (recording && bosses.find((b) => b.id === recording.bossId)?.patterns) || [];
  const recLanes = patterns.map((p) => ({
    id: p.id, label: p.name, color: p.color,
    marks: clean.filter((e) => e.pid === p.id).map((e) => ({ id: e.id, rel: e.rel, color: p.color, faint: e.source === 'auto', title: `${p.name} ${fmtTime(e.rel)} (${e.source === 'auto' ? '자동' : '직접'})`, onClick: () => seekTo(e.t) })),
  }));
  const bossLanes = allLists.map(({ rec: r, events }) => ({
    // 녹화본 이름 앞의 보스 이름은 반복되니 빼고 보여준다 ("루드라 12/7 14:18" → "12/7 14:18")
    id: r.id,
    label: (boss.name && r.name.startsWith(boss.name) && r.name.slice(boss.name.length).trim()) || r.name,
    color: r.id === recId ? '#fff' : '#8b93a5',
    marks: events.map((e) => ({
      id: e.id, rel: e.rel, color: pById.get(e.pid)?.color ?? '#888', faint: false,
      title: `${pById.get(e.pid)?.name} ${fmtTime(e.rel)}`,
      onClick: () => {
        if (r.id !== recId) setRecId(r.id);
        else seekTo(e.t);
      },
    })),
  }));

  return (
    <section className="pattern-lab">
      {/* 보스 목록 */}
      <div className="boss-tabs">
        {bosses.map((b) => (
          <button key={b.id} className={b.id === bossId ? 'active' : ''} onClick={() => setBossId(b.id)} disabled={!!scan}>
            {b.name || '이름 없음'}
          </button>
        ))}
        <button onClick={addBoss} disabled={!!scan}>+ 보스</button>
      </div>

      <div className="panel lab-top">
        <input className="boss-name" value={boss.name} onChange={(e) => updateBoss(() => ({ name: e.target.value }))} placeholder="보스 이름 (예: 루드라)" />
        {recording ? (
          <>
            <span className="rec-live">● 녹화 중 {fmtTime(recording.elapsed).replace(/\.\d$/, '')} · {fmtBytes(recording.size)}</span>
            <button className="rec-stop" onClick={() => recording.ctrl.stop()}>■ 정지</button>
          </>
        ) : (
          <>
            <button className="rec-btn" onClick={startRec} disabled={!canRecord()} title={canRecord() ? '' : '이 브라우저는 화면 녹화를 지원하지 않아요'}>
              ● 녹화
            </button>
            <select value={bitrate} onChange={(e) => setBitrate(Number(e.target.value))} title="화질이 높을수록 파일이 커져요">
              <option value={2_500_000}>화질 낮음 (~19MB/분)</option>
              <option value={5_000_000}>화질 보통 (~38MB/분)</option>
              <option value={8_000_000}>화질 높음 (~60MB/분)</option>
            </select>
            <select
              value={hotMod}
              onChange={(e) => { setHotMod(e.target.value); localStorage.setItem(HOTKEY_MOD_KEY, e.target.value); }}
              title="녹화 중 패턴 표시 단축키"
            >
              {Object.keys(MODS).map((m) => <option key={m} value={m}>단축키 {m}+숫자</option>)}
            </select>
            <label className="check" title="단축키를 누를 때 짧은 소리로 알려줘요">
              <input type="checkbox" checked={beepOn} onChange={(e) => { setBeepOn(e.target.checked); localStorage.setItem(HOTKEY_BEEP_KEY, e.target.checked ? '1' : '0'); }} />
              소리
            </label>
          </>
        )}
        <button onClick={() => videoFileRef.current?.click()}>영상 가져오기</button>
        <input ref={videoFileRef} type="file" accept="video/*" hidden onChange={(e) => { importVideo(e.target.files?.[0]); e.target.value = ''; }} />
        <button onClick={exportJson}>내보내기</button>
        <button onClick={() => importRef.current?.click()}>불러오기</button>
        <input ref={importRef} type="file" accept="application/json,.json" hidden onChange={(e) => { importJson(e.target.files?.[0]); e.target.value = ''; }} />
        <button className="link danger" onClick={removeBoss}>보스 삭제</button>
      </div>
      {recording && (
        <div className="notice live-panel">
          <div>
            <b>{recording.bossName}</b> 녹화 중이에요. 게임으로 돌아가서 플레이하세요.{' '}
            {desktop ? '끝나면 여기서 ■ 정지를 누르세요.' : '이 탭은 닫지 말고, 끝나면 ■ 정지나 브라우저의 “공유 중지”를 누르세요.'}
          </div>
          <div className="live-keys">
            {recPatterns.map((p, i) => (
              <span key={p.id} style={{ borderColor: p.color }}>
                <kbd>{hotMod}+{i + 1}</kbd> {p.name}
              </span>
            ))}
            <span><kbd>{hotMod}+0</kbd> 전투 시작{recording.fightStart != null && ` ✓ ${fmtTime(recording.fightStart)}`}</span>
          </div>
          <div className="muted">
            표시 {recording.marks.length}개
            {recording.marks.slice(-5).reverse().map((m) => {
              const p = recPatterns.find((x) => x.id === m.pid);
              return <span key={m.id} style={{ color: p?.color }}> · {p?.name} {fmtTime(m.t)}</span>;
            })}
          </div>
          {!desktop && (
            <div className="muted">브라우저판은 게임 창이 앞에 있으면 단축키가 안 먹어요. 게임 중에 누르려면 설치판(PC 프로그램)을 쓰세요.</div>
          )}
        </div>
      )}
      <p className="muted small-note">
        {desktop
          ? '녹화를 누르면 녹화할 창을 고를 수 있어요. 아이온2 창(또는 전체 화면)을 고르세요. 녹화 중에는 게임 화면에서도 단축키로 패턴을 표시할 수 있어요. 녹화본은 이 PC 안에만 저장돼요.'
          : '녹화를 누르면 공유할 창을 고르는 창이 떠요. 아이온2 창(또는 전체 화면)을 고르세요. 녹화본은 이 브라우저 안에만 저장되고 어디에도 올라가지 않아요.'}
        {storage && storage.quota > 0 && <> · 사용 중 {fmtBytes(storage.usage)} / 가능 {fmtBytes(storage.quota)}</>}
      </p>
      {message && <div className="notice">{message}</div>}

      {/* 녹화본 목록 */}
      <div className="panel">
        <div className="panel-head">
          <h3>녹화본 ({recs.length})</h3>
        </div>
        {!recs.length ? (
          <p className="muted">아직 없어요. ● 녹화로 보스전을 녹화하거나, 영상 가져오기로 녹화 파일을 넣어 주세요.</p>
        ) : (
          <ul className="rec-list">
            {recs.map((r) => (
              <li key={r.id} className={r.id === recId ? 'active' : ''}>
                <button className="rec-open" onClick={() => setRecId(r.id)} disabled={!!scan}>
                  <strong>{r.name}</strong>
                  <span className="muted">
                    {new Date(r.createdAt).toLocaleDateString()} · {r.duration ? fmtTime(r.duration).replace(/\.\d$/, '') : '길이 ?'}
                    {r.hasVideo ? ` · ${fmtBytes(r.size)}` : ' · 영상 없음'} · 기록 {cleanEvents(r.events, r.fightStart).length}
                  </span>
                </button>
                <span className="rec-actions">
                  <button className="link" onClick={() => renameRec(r)}>이름</button>
                  {r.hasVideo && <button className="link" onClick={() => downloadRec(r)}>다운로드</button>}
                  <button className="link danger" onClick={() => removeRec(r)} disabled={!!scan}>삭제</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="lab-grid">
        <div>
          <div className={`video-wrap ${selecting ? 'selecting' : ''}`}>
            {videoState === 'ready' ? (
              <video
                ref={videoRef}
                src={videoUrl}
                controls={!selecting}
                onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
                onLoadedMetadata={onLoadedMetadata}
              />
            ) : (
              <div className="video-empty">
                {videoState === 'loading' && <p>영상 불러오는 중…</p>}
                {videoState === 'missing' && <p>이 녹화본은 영상 없이 기록만 있어요.</p>}
                {videoState === 'none' && <p>위 목록에서 녹화본을 고르거나 새로 녹화해 주세요.</p>}
              </div>
            )}
            <canvas
              ref={overlayRef}
              className="overlay"
              style={{ pointerEvents: selecting ? 'auto' : 'none' }}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerLeave={() => drag && onUp()}
            />
          </div>
          {videoState === 'ready' && (
            <div className="video-bar">
              <span className="muted">{rec?.name}</span>
              <span>
                {fmtTime(now)} <span className="muted">(전투 {fmtTime(now - fightStart)})</span>
              </span>
              <button onClick={setStart}>여기를 전투 시작으로 (S)</button>
            </div>
          )}
          {selecting && (
            <div className="notice">
              <strong>{pById.get(selecting)?.name}</strong> 기준 장면 지정 중 — 패턴이 보이는 장면에서 멈춘 뒤, 시전바 글자나 스킬 아이콘을 드래그하세요.{' '}
              <button className="link" onClick={() => setSelecting(null)}>취소</button>
            </div>
          )}
          {upcoming && (
            <div className="upcoming">
              방금: <b style={{ color: pById.get(upcoming.last.pid)?.color }}>{pById.get(upcoming.last.pid)?.name}</b> ({fmtTime(upcoming.last.rel)})
              {upcoming.opt ? (
                <>
                  {' '}→ 다음은 보통 <b style={{ color: pById.get(upcoming.opt.pid)?.color }}>{pById.get(upcoming.opt.pid)?.name}</b>{' '}
                  ({Math.round(upcoming.opt.prob * 100)}%, 약 {upcoming.opt.avgGap.toFixed(1)}초 뒤)
                  <span className="muted"> · 녹화본 {bossResult.runs}개 기준</span>
                </>
              ) : (
                <span className="muted"> — 다음 패턴 기록이 아직 없어요</span>
              )}
            </div>
          )}
        </div>

        <div>
          <div className="panel">
            <div className="panel-head">
              <h3>패턴</h3>
              <button onClick={addPattern} disabled={patterns.length >= 9}>+ 패턴</button>
            </div>
            <ul className="pattern-list">
              {patterns.map((p, i) => (
                <li key={p.id}>
                  <span className="key" style={{ background: p.color }}>{i + 1}</span>
                  <div className="pattern-main">
                    <input value={p.name} onChange={(e) => renamePattern(p.id, e.target.value)} />
                    <div className="pattern-tpl">
                      {p.template ? (
                        <>
                          <img src={p.template.thumb} alt="" title={`${p.templateFrom ?? ''} ${fmtTime(p.templateAt)} 장면`} />
                          <button className="link" onClick={() => clearTemplate(p.id)}>지우기</button>
                        </>
                      ) : (
                        <span className="muted">기준 장면 없음 (직접 표시만)</span>
                      )}
                    </div>
                  </div>
                  <div className="pattern-actions">
                    <button disabled={videoState !== 'ready'} onClick={() => tag(p.id)} title={`단축키 ${i + 1}`}>표시</button>
                    <button
                      disabled={videoState !== 'ready'}
                      className={selecting === p.id ? 'active' : ''}
                      onClick={() => setSelecting(selecting === p.id ? null : p.id)}
                    >
                      장면 지정
                    </button>
                    <button className="link" onClick={() => removePattern(p.id)} title="패턴 삭제">✕</button>
                  </div>
                </li>
              ))}
            </ul>
            <p className="muted small-note">
              패턴과 기준 장면은 보스마다 저장돼서, 같은 보스의 다른 녹화본에도 그대로 쓰여요.<br />
              단축키: <code>1</code>~<code>9</code> 패턴 표시 · <code>S</code> 전투 시작 · <code>Space</code> 재생/정지 · <code>←</code><code>→</code> 2초 이동
            </p>
          </div>

          <div className="panel">
            <h3>자동 찾기</h3>
            <div className="scan-settings">
              <label>
                간격
                <select value={settings.step} onChange={(e) => updateBoss((b) => ({ settings: { ...b.settings, step: Number(e.target.value) } }))}>
                  <option value={0.25}>0.25초 (정밀)</option>
                  <option value={0.5}>0.5초</option>
                  <option value={1}>1초 (빠름)</option>
                </select>
              </label>
              <label>
                민감도 {Math.round(settings.threshold * 100)}%
                <input
                  type="range" min="0.5" max="0.98" step="0.01" value={settings.threshold}
                  onChange={(e) => updateBoss((b) => ({ settings: { ...b.settings, threshold: Number(e.target.value) } }))}
                />
              </label>
              <label>
                묶는 시간
                <select value={settings.mergeWindow} onChange={(e) => updateBoss((b) => ({ settings: { ...b.settings, mergeWindow: Number(e.target.value) } }))}>
                  <option value={1.5}>1.5초</option>
                  <option value={3}>3초</option>
                  <option value={5}>5초</option>
                </select>
              </label>
            </div>
            <p className="muted small-note">민감도가 높을수록 기준 장면과 아주 비슷할 때만 잡아요. 엉뚱한 게 잡히면 올리고, 놓치면 내리세요.</p>
            {scan ? (
              <div className="scan-progress">
                <span className="muted scan-label">{scan.label}</span>
                <div className="bar"><div style={{ width: `${Math.round(scan.progress * 100)}%` }} /></div>
                <span>{Math.round(scan.progress * 100)}%</span>
                <button onClick={() => abortRef.current?.abort()}>중단</button>
              </div>
            ) : (
              <div className="row-actions">
                <button disabled={videoState !== 'ready' || !ready.length} onClick={() => runScan(false)}>
                  이 녹화본에서 찾기
                </button>
                <button disabled={!recs.some((r) => r.hasVideo) || !ready.length} onClick={() => runScan(true)}>
                  모든 녹화본에서 찾기 ({recs.filter((r) => r.hasVideo).length}개)
                </button>
              </div>
            )}
            {!ready.length && <p className="muted small-note">먼저 패턴에 “장면 지정”을 해 주세요.</p>}
          </div>
        </div>
      </div>

      {/* 분석 */}
      <div className="panel">
        <div className="panel-head">
          <h3>
            {scope === 'boss' ? `녹화본별 타임라인 (${bossResult.runs}개, ${bossResult.total}번)` : `타임라인 (${recResult.total}번, 전투 시작 ${fmtTime(fightStart)} 기준)`}
          </h3>
          <div className="seg">
            <button className={scope === 'rec' ? 'active' : ''} onClick={() => setScope('rec')}>이 녹화본</button>
            <button className={scope === 'boss' ? 'active' : ''} onClick={() => setScope('boss')}>보스 전체</button>
          </div>
        </div>
        {scope === 'boss' ? (
          <Timeline lanes={bossLanes} span={bossSpan} />
        ) : (
          <Timeline lanes={recLanes} span={recSpan} now={now - fightStart} />
        )}
        {scope === 'boss' && (
          <p className="muted small-note">
            녹화본마다 “전투 시작”을 맞춰 두면 같은 시간축으로 비교돼요. 표시를 누르면 그 녹화본으로 이동해요.
          </p>
        )}
      </div>

      <div className="panels">
        <div className="panel">
          <h3>패턴별 주기 {scope === 'boss' && <span className="muted">(녹화본 {bossResult.runs}개 합산)</span>}</h3>
          <table className="kv stats">
            <thead>
              <tr><th>패턴</th><td>횟수</td><td>{scope === 'boss' ? '첫 등장(평균)' : '첫 등장'}</td><td>평균 간격</td><td>최소~최대</td></tr>
            </thead>
            <tbody>
              {result.perPattern.map((r) => (
                <tr key={r.pattern.id}>
                  <th style={{ color: r.pattern.color }}>{r.pattern.name}</th>
                  <td>{r.count}</td>
                  <td>{fmtTime(r.first)}</td>
                  <td>{r.avgGap == null ? '—' : `${r.avgGap.toFixed(1)}초`}</td>
                  <td>{r.minGap == null ? '—' : `${r.minGap.toFixed(1)}~${r.maxGap.toFixed(1)}초`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="panel">
          <h3>다음 패턴 예측 {scope === 'boss' && <span className="muted">(합산)</span>}</h3>
          <ul className="plain">
            {result.next.map((n) => (
              <li key={n.pattern.id}>
                <b style={{ color: n.pattern.color }}>{n.pattern.name}</b> 다음 →{' '}
                {n.options.length ? (
                  n.options.slice(0, 3).map((o, i) => (
                    <span key={o.pid}>
                      {i > 0 && ', '}
                      <span style={{ color: pById.get(o.pid)?.color }}>{pById.get(o.pid)?.name}</span>{' '}
                      <span className="muted">{Math.round(o.prob * 100)}% · {o.avgGap.toFixed(1)}초</span>
                    </span>
                  ))
                ) : (
                  <span className="muted">기록 없음</span>
                )}
              </li>
            ))}
          </ul>
        </div>

        {scope === 'rec' && rec && (
          <div className="panel">
            <h3>기록 ({clean.length})</h3>
            <ul className="event-list">
              {clean.map((e) => (
                <li key={e.id}>
                  <button className="link" onClick={() => seekTo(e.t)}>{fmtTime(e.rel)}</button>
                  <span style={{ color: pById.get(e.pid)?.color }}>{pById.get(e.pid)?.name}</span>
                  <span className="muted">{e.source === 'auto' ? `자동 ${Math.round(e.score * 100)}%` : e.source === 'live' ? '녹화 중' : '직접'}</span>
                  <button className="link" onClick={() => updateRec(rec.id, (r) => ({ events: r.events.filter((x) => x.id !== e.id) }))}>✕</button>
                </li>
              ))}
            </ul>
            {rec.events.length > 0 && (
              <button className="link danger" onClick={() => confirm('이 녹화본의 기록을 모두 지울까요?') && updateRec(rec.id, () => ({ events: [] }))}>
                이 녹화본 기록 지우기
              </button>
            )}
          </div>
        )}
      </div>

      {picker && (
        <div className="picker-backdrop" onClick={() => picker.resolve(null)}>
          <div className="picker" onClick={(e) => e.stopPropagation()}>
            <div className="panel-head">
              <h3>녹화할 창 고르기</h3>
              <button onClick={() => picker.resolve(null)}>취소</button>
            </div>
            <div className="picker-grid">
              {[...picker.sources]
                .sort((a, b) => /aion/i.test(b.name) - /aion/i.test(a.name))
                .map((s) => (
                  <button key={s.id} onClick={() => picker.resolve(s.id)} title={s.name}>
                    <img src={s.thumb} alt="" />
                    <span>{s.id.startsWith('screen') ? `🖥 ${s.name}` : s.name}</span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Timeline({ lanes, span, now }) {
  const W = 1000, lane = 22, pad = 120, H = Math.max(1, lanes.length) * lane + 24;
  const x = (t) => pad + (Math.max(0, t) / span) * (W - pad - 10);
  const tickStep = span > 600 ? 60 : span > 180 ? 30 : 10;
  const ticks = [];
  for (let t = 0; t <= span; t += tickStep) ticks.push(t);
  const short = (s) => (s.length > 14 ? `${s.slice(0, 13)}…` : s);

  return (
    <svg className="timeline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="패턴 타임라인">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={0} y2={H - 18} className="tick" />
          <text x={x(t)} y={H - 4} className="tick-label" textAnchor="middle">{fmtTime(t).replace(/\.\d$/, '')}</text>
        </g>
      ))}
      {lanes.map((l, i) => (
        <g key={l.id}>
          <text x={4} y={i * lane + 15} className="lane-label" fill={l.color}>
            {short(l.label)}
            <title>{l.label}</title>
          </text>
          <line x1={pad} x2={W - 10} y1={i * lane + 11} y2={i * lane + 11} className="lane" />
          {l.marks.map((m) => (
            <rect key={m.id} x={x(m.rel) - 3} y={i * lane + 3} width={6} height={16} rx={2} fill={m.color} opacity={m.faint ? 0.75 : 1} onClick={m.onClick} style={{ cursor: 'pointer' }}>
              <title>{m.title}</title>
            </rect>
          ))}
        </g>
      ))}
      {now != null && now >= 0 && now <= span && <line x1={x(now)} x2={x(now)} y1={0} y2={H - 18} className="now" />}
    </svg>
  );
}
