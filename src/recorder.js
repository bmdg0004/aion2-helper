// 화면 녹화 (브라우저의 화면 공유 + MediaRecorder).
// 게임에는 손대지 않고, 사용자가 고른 창/화면을 영상으로 담기만 한다.

const MIME_CANDIDATES = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];

export const canRecord = () => !!navigator.mediaDevices?.getDisplayMedia && typeof MediaRecorder !== 'undefined';

/**
 * 녹화를 시작한다. 사용자가 공유할 창을 고르는 창이 뜬다.
 * 반환값의 finished 는 녹화가 끝나면(정지 버튼이든 브라우저의 "공유 중지"든) 영상 Blob 으로 풀린다.
 */
export async function startScreenRecording({ bitrate = 5_000_000, onSize, pickSource } = {}) {
  if (!canRecord()) throw new Error('이 브라우저는 화면 녹화를 지원하지 않아요. 크롬이나 엣지에서 열어 주세요.');
  // 설치판(PC 프로그램)은 브라우저 공유 창이 없어서 앱이 직접 창 목록을 보여준다
  if (pickSource && !(await pickSource())) throw new Error('화면 공유를 취소했어요.');

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30 } }, audio: true });
  } catch (e) {
    if (e?.name === 'NotAllowedError') throw new Error('화면 공유를 취소했어요.');
    throw e;
  }

  const mimeType = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate });
  const chunks = [];
  let size = 0;
  rec.ondataavailable = (e) => {
    if (!e.data?.size) return;
    chunks.push(e.data);
    size += e.data.size;
    onSize?.(size);
  };

  const startedAt = performance.now();
  const finished = new Promise((resolve) => {
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      resolve({
        blob: new Blob(chunks, { type: rec.mimeType || 'video/webm' }),
        duration: (performance.now() - startedAt) / 1000,
      });
    };
  });
  // 브라우저 쪽 "공유 중지"를 눌러도 정상 종료
  stream.getVideoTracks()[0]?.addEventListener('ended', () => rec.state !== 'inactive' && rec.stop());

  rec.start(1000);
  return {
    startedAt,
    finished,
    stop: () => {
      if (rec.state !== 'inactive') rec.stop();
      return finished;
    },
  };
}
