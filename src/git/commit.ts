const SHORTEST_HASH = 7;

export function sameCommit(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return left === right;
  if (left === right) return true;

  const shorter = left.length <= right.length ? left : right;
  const longer = shorter === left ? right : left;
  return shorter.length >= SHORTEST_HASH && longer.toLowerCase().startsWith(shorter.toLowerCase());
}
