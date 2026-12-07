// 녹화 영상 속 "기준 장면"(보스 시전바 글자, 스킬 아이콘 등)을 찾는 템플릿 매칭.
// 영상은 브라우저 안에서만 읽고 어디에도 올리지 않는다.

const MAX_TEMPLATE_PIXELS = 1600; // 템플릿을 이 정도 픽셀 수로 줄여서 비교 (속도용)

/** 기준 영역(rect, 영상 원본 좌표)을 비교용 크기로 줄이는 배율 */
export function templateScale(rect) {
  return Math.min(1, Math.sqrt(MAX_TEMPLATE_PIXELS / Math.max(1, rect.w * rect.h)));
}

/** 기준 영역 주변을 얼마나 넓게 찾을지 (영상 원본 픽셀) */
export function searchMargin(rect) {
  return Math.round(Math.max(rect.w, rect.h) * 0.2 + 6);
}

function toGray(imageData) {
  const { data, width, height } = imageData;
  const g = new Float32Array(width * height);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) {
    g[j] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  return g;
}

const canvas = () => {
  const c = document.createElement('canvas');
  return [c, c.getContext('2d', { willReadFrequently: true })];
};

/** 영상의 현재 프레임에서 rect 영역을 잘라 { gray, w, h, mean, std, thumb } 로 */
export function captureTemplate(video, rect) {
  const s = templateScale(rect);
  const w = Math.max(4, Math.round(rect.w * s));
  const h = Math.max(4, Math.round(rect.h * s));
  const [c, ctx] = canvas();
  c.width = w;
  c.height = h;
  ctx.drawImage(video, rect.x, rect.y, rect.w, rect.h, 0, 0, w, h);
  const gray = toGray(ctx.getImageData(0, 0, w, h));
  const { mean, std } = stats(gray);

  // 목록에 보여줄 썸네일
  const [tc, tctx] = canvas();
  const ts = Math.min(1, 160 / rect.w);
  tc.width = Math.max(1, Math.round(rect.w * ts));
  tc.height = Math.max(1, Math.round(rect.h * ts));
  tctx.drawImage(video, rect.x, rect.y, rect.w, rect.h, 0, 0, tc.width, tc.height);

  return { gray: Array.from(gray, (v) => Math.round(v)), w, h, mean, std, thumb: tc.toDataURL('image/png') };
}

function stats(arr) {
  let sum = 0, sum2 = 0;
  for (const v of arr) {
    sum += v;
    sum2 += v * v;
  }
  const mean = sum / arr.length;
  return { mean, std: Math.sqrt(Math.max(0, sum2 / arr.length - mean * mean)) };
}

/**
 * 현재 프레임에서 패턴의 기준 장면과 가장 비슷한 정도(정규화 상관, -1~1)를 구한다.
 * 기준 영역 주변(searchMargin)만 훑는다.
 */
export function matchScore(video, pattern, work) {
  const { rect, template: t } = pattern;
  const s = t.w / rect.w;
  const m = searchMargin(rect);
  const vw = video.videoWidth, vh = video.videoHeight;
  const sx = Math.max(0, rect.x - m), sy = Math.max(0, rect.y - m);
  const ex = Math.min(vw, rect.x + rect.w + m), ey = Math.min(vh, rect.y + rect.h + m);
  const rw = Math.max(t.w, Math.round((ex - sx) * s));
  const rh = Math.max(t.h, Math.round((ey - sy) * s));

  const [c, ctx] = work;
  c.width = rw;
  c.height = rh;
  ctx.drawImage(video, sx, sy, ex - sx, ey - sy, 0, 0, rw, rh);
  const region = toGray(ctx.getImageData(0, 0, rw, rh));

  const tpl = t.gray;
  const n = t.w * t.h;
  if (t.std < 1e-3) return 0;
  let best = -1;
  for (let oy = 0; oy <= rh - t.h; oy++) {
    for (let ox = 0; ox <= rw - t.w; ox++) {
      let sum = 0, sum2 = 0, cross = 0;
      for (let y = 0; y < t.h; y++) {
        const ro = (oy + y) * rw + ox;
        const to = y * t.w;
        for (let x = 0; x < t.w; x++) {
          const v = region[ro + x];
          sum += v;
          sum2 += v * v;
          cross += v * tpl[to + x];
        }
      }
      const mean = sum / n;
      const variance = sum2 / n - mean * mean;
      if (variance < 1e-3) continue;
      const ncc = (cross / n - mean * t.mean) / (Math.sqrt(variance) * t.std);
      if (ncc > best) best = ncc;
    }
  }
  return best;
}

/** 두 영역이 겹치는 정도 (작은 쪽 넓이 대비) */
function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}

function seek(video, t) {
  return new Promise((resolve, reject) => {
    const done = () => {
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', fail);
      resolve();
    };
    const fail = () => {
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', fail);
      reject(new Error('영상을 읽지 못했어요'));
    };
    video.addEventListener('seeked', done);
    video.addEventListener('error', fail);
    video.currentTime = t;
  });
}

/** 숨겨진 별도 video 로 영상 전체를 step 초 간격으로 훑어서 패턴별 감지 시점을 돌려준다 */
export async function scanVideo(src, patterns, { step, threshold, mergeWindow, onProgress, signal }) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.src = src;
  await new Promise((res, rej) => {
    video.onloadeddata = res;
    video.onerror = () => rej(new Error('영상을 열지 못했어요'));
  });

  // 브라우저로 녹화한 webm 등은 끝까지 한 번 이동해야 길이를 알 수 있다
  if (!Number.isFinite(video.duration)) await seek(video, 1e9);
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('영상 길이를 알 수 없어요');
  const work = canvas();
  const hits = new Map(patterns.map((p) => [p.id, []]));
  // 같은 자리(예: 보스 시전바)를 쓰는 패턴끼리는 경쟁시킨다: 글자만 다른 시전바는 서로도 꽤 비슷하게 나오므로
  const rivals = new Map(patterns.map((p) => [p.id, patterns.filter((q) => q.id !== p.id && overlap(p.rect, q.rect) > 0.3)]));

  for (let t = 0; t <= duration; t += step) {
    if (signal?.aborted) break;
    await seek(video, Math.min(t, duration - 0.01));
    const scores = new Map(patterns.map((p) => [p.id, matchScore(video, p, work)]));
    for (const p of patterns) {
      const score = scores.get(p.id);
      if (score < threshold) continue;
      if (rivals.get(p.id).some((q) => scores.get(q.id) > score)) continue;
      hits.get(p.id).push({ t, score });
    }
    onProgress?.(Math.min(1, t / duration));
  }
  video.removeAttribute('src');
  video.load();

  // 연속으로 잡힌 프레임은 한 번의 패턴으로 합친다 (처음 잡힌 시점 기준)
  const events = [];
  for (const p of patterns) {
    let cur = null;
    for (const h of hits.get(p.id)) {
      if (cur && h.t - cur.last <= mergeWindow) {
        cur.last = h.t;
        cur.score = Math.max(cur.score, h.score);
      } else {
        if (cur) events.push(cur);
        cur = { pid: p.id, t: h.t, last: h.t, score: h.score };
      }
    }
    if (cur) events.push(cur);
  }
  return events.map(({ pid, t, score }) => ({ pid, t, score, source: 'auto' }));
}
