# 아이온2 헬퍼

아이온2 캐릭터 조회, 내 목록 랭킹, 장비 비교, 아이템 사전, 보스 패턴 녹화·분석을 한 곳에서 하는 PC 프로그램이에요.

## 설치

[Releases](https://github.com/bmdg0004/aion2-helper/releases/latest)에서 `Aion2Helper-Setup-x.y.z.exe`를 받아 실행하세요.
설치한 뒤에는 새 버전이 나오면 자동으로 내려받아 업데이트돼요.

서명되지 않은 프로그램이라 처음 실행할 때 "Windows의 PC 보호"가 뜨면 **추가 정보 → 실행**을 누르세요.

## 개발

```
npm install
npm run dev          # 웹 버전 (http://localhost:5190)
npm run desktop      # PC 프로그램으로 실행
npm run dist:win     # 설치 파일만 만들기 (release/)
npm run release:win  # package.json 버전을 올린 뒤: 설치 파일을 GitHub Release로 올리기 (GH_TOKEN 필요)
```

비공식 도구이며 엔씨소프트와 관계가 없어요. 게임 프로그램에는 손대지 않고, 공식 사이트의 공개 정보와 화면 녹화만 사용해요.
