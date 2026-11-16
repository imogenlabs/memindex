import { exactTitleIdentity, tokenizeWs } from './normalize.js';
import { tfidfCosine } from './tfidfCosine.js';
import { vetoFires } from './idfVeto.js';

export type DedupTier = 'exact' | 'candidate' | 'none';
export type DedupMethod = 'exact' | 'idf_cosine' | 'none';

export interface ClassifyThresholds {
  cosineThreshold: number;
  vetoThetaIdf: number;
  minSharedTokens?: number;
}

export interface PairClassification {
  tier: DedupTier;
  method: DedupMethod;
  score: number;
}

export interface FuzzyDedupConfig {
  enabled: boolean;
  cosineThreshold: number;
  idfVetoDf: number;
}

export function classifyPair(
  a: string | null | undefined,
  b: string | null | undefined,
  idfFn: (t: string) => number,
  thresholds: ClassifyThresholds
): PairClassification {
  const normA = exactTitleIdentity(a);
  if (normA !== '' && normA === exactTitleIdentity(b)) {
    return { tier: 'exact', method: 'exact', score: 1 };
  }
  const ta = tokenizeWs(a);
  const tb = tokenizeWs(b);
  const minShared = thresholds.minSharedTokens ?? 2;
  const setB = new Set(tb);
  let shared = 0;
  for (const t of new Set(ta)) if (setB.has(t)) shared++;
  if (shared < minShared) return { tier: 'none', method: 'none', score: 0 };
  const score = tfidfCosine(ta, tb, idfFn);
  if (score >= thresholds.cosineThreshold && !vetoFires(ta, tb, idfFn, thresholds.vetoThetaIdf)) {
    return { tier: 'candidate', method: 'idf_cosine', score };
  }
  return { tier: 'none', method: 'none', score };
}
