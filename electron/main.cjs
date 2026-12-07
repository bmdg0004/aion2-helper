// 아이온2 헬퍼 PC 프로그램 (Electron).
// - 빌드된 웹앱(dist)을 app:// 주소로 띄운다 (주소가 고정이라 녹화본 저장소가 유지된다)
// - /px/* 요청은 개발 서버 프록시와 똑같이 아이온2 사이트로 중계한다
// - 녹화할 창 목록, 녹화 중 전역 단축키를 웹앱에 제공한다
const { app, BrowserWindow, protocol, session, desktopCapturer, globalShortcut, ipcMain, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const https = require('node:https');
const { autoUpdater } = require('electron-updater');

const DIST = path.join(__dirname, '..', 'dist');
const DEV_URL = process.env.AION2_DEV_URL; // 개발 중: http://localhost:5190
const UPSTREAM = {
  web: 'https://aion2.plaync.com',
  search: 'https://api-search.plaync.com',
  goats: 'https://api-goats.plaync.com',
};
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

function proxy(request, url) {
  const m = url.pathname.match(/^\/px\/(web|search|goats)(\/.*)$/);
  const target = new URL(m[2] + url.search, UPSTREAM[m[1]]);
  return new Promise((resolve) => {
    const req = https.request(
      target,
      {
        method: request.method,
        headers: {
          Origin: 'https://aion2.plaync.com',
          Referer: 'https://aion2.plaync.com/',
          Accept: request.headers.get('accept') || 'application/json, */*',
          'Accept-Language': 'ko-KR,ko;q=0.9',
          'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/${process.versions.chrome}`,
        },
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const status = res.statusCode || 502;
          const body = [204, 304].includes(status) ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers: { 'content-type': res.headers['content-type'] || 'application/json' } }));
        });
      },
    );
    const fail = (e) => resolve(new Response(JSON.stringify({ error: String(e.message || e) }), { status: 502 }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', fail);
    req.end();
  });
}

function serveFile(url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(DIST, rel));
  if (!file.startsWith(DIST) || !fs.existsSync(file)) return new Response('Not found', { status: 404 });
  return new Response(fs.readFileSync(file), { headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' } });
}

let win;
let chosenSourceId = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: '아이온2 헬퍼',
    backgroundColor: '#0f1218',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      backgroundThrottling: false, // 게임하는 동안(창이 뒤에 있어도) 녹화·단축키가 멈추지 않게
      autoplayPolicy: 'no-user-gesture-required', // 단축키 알림음
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadURL(DEV_URL || 'app://aion2/index.html');
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);

  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    return url.pathname.startsWith('/px/') ? proxy(request, url) : serveFile(url);
  });

  // 녹화할 창 목록 (웹앱이 고르기 창을 그린다)
  ipcMain.handle('sources:list', async () => {
    const list = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 320, height: 180 } });
    return list
      .filter((s) => s.name && !s.name.includes('아이온2 헬퍼'))
      .map((s) => ({ id: s.id, name: s.name, thumb: s.thumbnail.toDataURL() }));
  });
  ipcMain.handle('sources:choose', (_e, id) => {
    chosenSourceId = id;
  });
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    const id = chosenSourceId;
    chosenSourceId = null;
    const list = await desktopCapturer.getSources({ types: ['window', 'screen'] });
    const source = list.find((s) => s.id === id);
    if (!source) return callback({});
    callback({ video: source, audio: 'loopback' });
  });

  // 녹화 중에만 잡는 전역 단축키 (게임 창이 앞에 있어도 먹는다)
  ipcMain.handle('hotkeys:set', (e, accels) => {
    globalShortcut.unregisterAll();
    const failed = [];
    accels.forEach((accel, i) => {
      let ok = false;
      try {
        ok = globalShortcut.register(accel, () => e.sender.send('hotkey', i));
      } catch {
        ok = false;
      }
      if (!ok) failed.push(accel.replace('Control', 'Ctrl'));
    });
    return failed;
  });
  ipcMain.handle('hotkeys:clear', () => globalShortcut.unregisterAll());

  setupUpdater();
  createWindow();
});

// ---------- 자동 업데이트 (GitHub Releases) ----------
// 실행할 때 새 버전을 확인해서 뒤에서 내려받고, 다 받으면 화면에 "재시작해서 업데이트"를 띄운다.
// 사용자가 재시작하지 않으면 프로그램을 끌 때 설치된다 (녹화 중에 갑자기 꺼지지 않게).
function setupUpdater() {
  const send = (s) => win?.webContents.send('update', s);
  let lastVersion = '';
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('update:install', () => autoUpdater.quitAndInstall());
  ipcMain.handle('update:check', () => check());

  if (!app.isPackaged) {
    // 개발 중에는 확인하지 않는다
    ipcMain.removeHandler('update:check');
    ipcMain.handle('update:check', () => send({ state: 'latest' }));
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => send({ state: 'checking' }));
  autoUpdater.on('update-not-available', () => send({ state: 'latest' }));
  autoUpdater.on('update-available', (i) => {
    lastVersion = i.version;
    send({ state: 'downloading', version: i.version, percent: 0 });
  });
  autoUpdater.on('download-progress', (p) => send({ state: 'downloading', version: lastVersion, percent: p.percent }));
  autoUpdater.on('update-downloaded', (i) => send({ state: 'downloaded', version: i.version }));
  autoUpdater.on('error', (e) => send({ state: 'error', message: String(e?.message || e).split(/\r?\n/)[0].slice(0, 160) }));

  function check() {
    return autoUpdater.checkForUpdates().catch(() => {}); // 오류는 'error' 이벤트로 알린다
  }
  // 창이 뜬 뒤에 확인, 그 뒤로는 6시간마다
  app.once('browser-window-created', (_e, w) => w.webContents.once('did-finish-load', check));
  setInterval(check, 6 * 60 * 60 * 1000);
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
