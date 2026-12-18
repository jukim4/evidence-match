// 회사 이름 검색 (공백·대소문자 무시). 브라우저·서버 공통 (파일을 읽지 않음).
export function searchByName<T extends { name: string }>(items: T[], q: string): T[] {
  const norm = (s: string) => s.replace(/\s/g, "").toLowerCase();
  const k = norm(q);
  if (!k) return [];
  return items.filter((x) => norm(x.name).includes(k));
}
