export function vetoFires(
  a: string[],
  b: string[],
  idfFn: (t: string) => number,
  thetaIdf: number
): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  for (const t of setA) if (!setB.has(t) && idfFn(t) > thetaIdf) return true;
  for (const t of setB) if (!setA.has(t) && idfFn(t) > thetaIdf) return true;
  return false;
}
