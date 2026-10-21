function idfVector(tokens: string[], idfFn: (t: string) => number): Map<string, number> {
  const v = new Map<string, number>();
  for (const t of new Set(tokens)) v.set(t, idfFn(t));
  return v;
}

export function tfidfCosine(a: string[], b: string[], idfFn: (t: string) => number): number {
  const va = idfVector(a, idfFn);
  const vb = idfVector(b, idfFn);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const [t, w] of va) {
    normA += w * w;
    const wb = vb.get(t);
    if (wb !== undefined) dot += w * wb;
  }
  for (const [, w] of vb) normB += w * w;
  if (normA === 0 || normB === 0) return 0;
  return dot / Math.sqrt(normA * normB);
}
