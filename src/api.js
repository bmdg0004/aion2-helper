// 아이온2 공식 홈페이지(aion2.plaync.com)가 내부적으로 쓰는 엔드포인트.
// 공개 문서화된 API가 아니므로 예고 없이 바뀔 수 있다.

const qs = (params) =>
  new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''),
  ).toString();

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${res.status} ${res.statusText}${body ? ` - ${body.slice(0, 200)}` : ''}`);
  }
  return res.json();
}

// ---- 기초 데이터 ----
export const getServers = () => get(`/px/web/api/gameinfo/servers?lang=ko`).then((d) => d.serverList ?? []);
export const getClasses = () => get(`/px/web/api/gameinfo/classes?lang=ko`).then((d) => d.classList ?? []);

// ---- 캐릭터 ----
export const searchCharacters = ({ keyword, serverId, page = 1, size = 30 }) =>
  get(`/px/search/aion2/search/v2/character?${qs({ keyword, serverId: serverId ?? '', page, size })}`);

// characterId 는 검색 결과에서 이미 URL 인코딩된 상태(%3D 등)로 오므로 디코딩 후 다시 인코딩한다.
const charQuery = (characterId, serverId) =>
  qs({ lang: 'ko', characterId: decodeURIComponent(characterId), serverId });

export const getCharacterInfo = (characterId, serverId) =>
  get(`/px/web/api/character/info?${charQuery(characterId, serverId)}`);

export const getCharacterEquipment = (characterId, serverId) =>
  get(`/px/web/api/character/equipment?${charQuery(characterId, serverId)}`);

export const profileImageUrl = (path) =>
  !path ? '' : path.startsWith('http') ? path : `https://profileimg.plaync.com${path}`;

// ---- 아이템 사전 ----
const GOATS = '/px/goats/aion2/v2.0';
export const getItemGrades = () => get(`${GOATS}/game/item/grade?locale=ko-KR`);
export const getItemCategories = () => get(`${GOATS}/game/item/category?locale=ko-KR`);
export const searchItems = ({ searchKeyword, page = 1, size = 30 }) =>
  get(`${GOATS}/dict/search/item?${qs({ searchKeyword, page, size, locale: 'ko-KR' })}`);
