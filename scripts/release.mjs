// 새 버전 배포: package.json 버전을 올린 뒤 `npm run release:win`
// 1) GitHub에 초안 릴리스를 먼저 만들고 2) 설치 파일·latest.yml을 올린 뒤 3) 공개한다.
// (초안을 미리 만들어 두지 않으면 electron-builder가 릴리스를 동시에 두 번 만들다 실패한다)
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const tag = `v${version}`;
const token = execSync('gh auth token').toString().trim();

// 메인 프로세스 코드에 문법 오류가 있으면 설치판이 켜지지도 않으니 먼저 확인
run('node --check electron/main.cjs && node --check electron/preload.cjs', { shell: true });
run(`gh release create ${tag} --draft --target main --title "아이온2 헬퍼 ${tag}" --notes "설치: Aion2Helper-Setup-${version}.exe 를 받아 실행하세요. 이미 설치했다면 자동으로 업데이트돼요."`);
run('npx vite build');
run('npx electron-builder --win nsis --publish always', { env: { ...process.env, GH_TOKEN: token } });
run(`gh release edit ${tag} --draft=false --latest`);
console.log(`\n${tag} 배포 완료`);
