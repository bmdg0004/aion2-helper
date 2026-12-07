import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 아이온2 공식 사이트가 쓰는 엔드포인트들은 브라우저에서 직접 부르면 CORS에 막히므로
// 개발 서버(및 preview 서버)에서 프록시로 중계한다.
const target = (host) => ({
  target: host,
  changeOrigin: true,
  secure: true,
  headers: {
    Origin: 'https://aion2.plaync.com',
    Referer: 'https://aion2.plaync.com/',
  },
});

const proxy = {
  // 캐릭터 상세/장비, 서버·직업 목록
  '/px/web': { ...target('https://aion2.plaync.com'), rewrite: (p) => p.replace(/^\/px\/web/, '') },
  // 캐릭터 검색
  '/px/search': { ...target('https://api-search.plaync.com'), rewrite: (p) => p.replace(/^\/px\/search/, '') },
  // 아이템 사전
  '/px/goats': { ...target('https://api-goats.plaync.com'), rewrite: (p) => p.replace(/^\/px\/goats/, '') },
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5190, strictPort: true, proxy },
  preview: { port: 5191, proxy },
});
