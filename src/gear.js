// 장비 비교용 헬퍼

export const SLOT_KO = {
  MainHand: '주무기', SubHand: '보조무기',
  Helmet: '투구', Shoulder: '견갑', Torso: '흉갑', Pants: '각반', Gloves: '장갑', Boots: '장화', Cape: '망토',
  Belt: '허리띠', Necklace: '목걸이', Earring1: '귀걸이1', Earring2: '귀걸이2',
  Ring1: '반지1', Ring2: '반지2', Bracelet1: '팔찌1', Bracelet2: '팔찌2',
  Brooch1: '브로치1', Brooch2: '브로치2', Pendant: '펜던트', Amulet: '아뮬렛',
  Rune1: '룬1', Rune2: '룬2',
  Arcana1: '아르카나1', Arcana2: '아르카나2', Arcana3: '아르카나3',
  Arcana4: '아르카나4', Arcana5: '아르카나5', Arcana6: '아르카나6',
};
export const slotName = (s) => SLOT_KO[s] ?? s;

// /game/item/grade 응답 순서 기준. 목록에 없는 등급(룬의 Special 등)은 비교하지 않는다.
const GRADE_RANK = { Common: 1, Rare: 2, Legend: 3, Unique: 4, Epic: 5 };

/** a가 더 좋으면 1, b가 더 좋으면 -1, 판단 불가/동일하면 0 */
export function compareItems(a, b) {
  if (a && !b) return 1;
  if (!a && b) return -1;
  if (!a && !b) return 0;
  const ga = GRADE_RANK[a.grade];
  const gb = GRADE_RANK[b.grade];
  if (ga && gb && ga !== gb) return ga > gb ? 1 : -1;
  const ea = a.enchantLevel ?? 0, eb = b.enchantLevel ?? 0;
  if (ea !== eb) return ea > eb ? 1 : -1;
  const xa = a.exceedLevel ?? 0, xb = b.exceedLevel ?? 0;
  if (xa !== xb) return xa > xb ? 1 : -1;
  return 0;
}

export function summarize(info, equip) {
  const list = equip?.equipment?.equipmentList ?? [];
  const stats = info?.stat?.statList ?? [];
  const itemLevel = stats.find((s) => s.name === '아이템레벨' || /itemlevel/i.test(s.type ?? ''))?.value;
  return {
    combatPower: info?.profile?.combatPower ?? 0,
    itemLevel: itemLevel ?? null,
    enchantSum: list.reduce((n, it) => n + (it.enchantLevel ?? 0), 0),
    exceedSum: list.reduce((n, it) => n + (it.exceedLevel ?? 0), 0),
    count: list.length,
  };
}
