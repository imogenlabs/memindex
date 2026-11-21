// SPDX-License-Identifier: Apache-2.0

import type { CorpusObservation } from './types.js';
import { logger } from '../../../utils/logger.js';

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'it', 'its', 'this', 'that', 'these', 'those', 'what', 'which', 'who',
  'whom', 'how', 'why', 'when', 'where', 'did', 'do', 'does', 'done', 'i', 'we', 'you', 'my', 'our',
  'your', 'about', 'from', 'by', 'as', 'at', 'so', 'if', 'not', 'no', 'yes', 'can', 'could',
  'would', 'should', 'there', 'their', 'them', 'they', 'he', 'she', 'his', 'her', 'has', 'have',
  'had', 'just', 'also', 'more', 'most', 'some', 'any', 'all', 'into', 'than', 'then', 'use',
  'used', 'using', 'get', 'got', 'make', 'made', 'am', 's',
]);

// Normalize matching keys only: the model still receives the original text.
function words(text: string): string[] {
  return text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{M}\p{N}_]+/u);
}

// Canonical composition can shorten words, including Hangul syllables.
const wordLength = (word: string): number => word.normalize('NFD').length;

// Han and kana can form words without spaces. Marks stay attached but do not
// count as letters; script extensions include the kana prolonged sound mark.
const HAN_OR_KANA_TERM = /^(?:(?=\p{L})[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]\p{M}*){2,}$/u;

const FIELD_WEIGHTS: Array<{ text: (observation: CorpusObservation) => string; weight: number }> = [
  { text: observation => observation.title, weight: 4 },
  { text: observation => observation.concepts.join(' '), weight: 3 },
  { text: observation => observation.subtitle ?? '', weight: 3 },
  { text: observation => observation.facts.join(' '), weight: 2 },
  { text: observation => observation.type, weight: 2 },
  { text: observation => observation.narrative ?? '', weight: 1 },
  { text: observation => observation.files_read.join(' '), weight: 1 },
  { text: observation => observation.files_modified.join(' '), weight: 1 },
  { text: observation => observation.project, weight: 1 },
];

function scoreObservation(observation: CorpusObservation, terms: string[]): number {
  const weights = new Map<string, number>();
  for (const field of FIELD_WEIGHTS) {
    for (const token of words(field.text(observation))) {
      if (!token) continue;
      const current = weights.get(token);
      if (current === undefined || field.weight > current) weights.set(token, field.weight);
    }
  }

  let score = 0;
  for (const term of terms) {
    const exact = weights.get(term);
    if (exact !== undefined) {
      score += exact;
      continue;
    }
    const allowSubstring = HAN_OR_KANA_TERM.test(term);
    if (!allowSubstring && wordLength(term) < 3) continue;
    for (const [token, weight] of weights) {
      if (allowSubstring ? token.includes(term) : token.startsWith(term)) {
        score += weight * 0.5;
        break;
      }
    }
  }
  return score;
}

/** Keep matching evidence first, retaining the full corpus when nothing matches. */
export function selectCorpusObservations(observations: CorpusObservation[], question: string): CorpusObservation[] {
  const terms = [...new Set(words(question).filter(term => wordLength(term) >= 2 && !STOP_WORDS.has(term)))];
  const scored = observations.map(observation => ({ observation, score: scoreObservation(observation, terms) }));
  const matching = scored.filter(entry => entry.score > 0);
  logger.debug('WORKER', 'Selected corpus evidence', {
    totalObservations: observations.length,
    matchingObservations: matching.length,
    termCount: terms.length,
    usedFullCorpus: matching.length === 0,
  });
  return (matching.length > 0 ? matching : scored).sort((a, b) =>
    b.score - a.score
    || b.observation.created_at_epoch - a.observation.created_at_epoch
    || a.observation.id - b.observation.id)
    .map(entry => entry.observation);
}
