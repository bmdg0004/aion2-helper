import { useEffect, useState } from 'react';

// 설치판에서만: 새 버전 확인 → 뒤에서 내려받기 → 다 받으면 "재시작해서 업데이트"
const desktop = typeof window !== 'undefined' ? window.aion2Desktop : undefined;

export default function UpdateBanner() {
  const [u, setU] = useState(null); // { state, version, percent, message }
  const [version, setVersion] = useState('');
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!desktop?.onUpdate) return;
    desktop.getVersion().then(setVersion);
    return desktop.onUpdate((s) => {
      setU(s);
      if (s.state === 'downloaded') setHidden(false);
    });
  }, []);

  if (!desktop) return null;
  const show = u && !hidden && ['downloading', 'downloaded', 'error'].includes(u.state);

  return (
    <>
      {version && (
        <button className="link app-version" title="새 버전 확인" onClick={() => { setHidden(false); desktop.checkUpdate(); }}>
          v{version}{u?.state === 'checking' ? ' · 확인 중…' : u?.state === 'latest' ? ' · 최신' : ''}
        </button>
      )}
      {show && (
        <div className="update-banner">
          {u.state === 'downloading' && <span>새 버전 v{u.version} 내려받는 중… {Math.round(u.percent ?? 0)}%</span>}
          {u.state === 'downloaded' && (
            <>
              <span>새 버전 v{u.version} 준비됐어요. 지금 재시작하거나, 다음에 프로그램을 끌 때 자동으로 설치돼요.</span>
              <button className="rec-btn" onClick={() => desktop.installUpdate()}>재시작해서 업데이트</button>
            </>
          )}
          {u.state === 'error' && <span className="muted">업데이트 확인 실패: {u.message}</span>}
          <button className="link" onClick={() => setHidden(true)}>닫기</button>
        </div>
      )}
    </>
  );
}
