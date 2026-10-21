const UNSAFE_CHARS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;

const TAG_FRAMING = { '<': '‹', '>': '›', '`': 'ˋ' };

export function stripUnsafeChars(value) {
  return String(value ?? '').replace(UNSAFE_CHARS, '');
}

export function sanitizeUntrustedText(value) {
  return stripUnsafeChars(value)
    .replace(/[<>`]/g, char => TAG_FRAMING[char])
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncateCodePoints(value, maxChars) {
  if (maxChars <= 0) return '';
  const chars = Array.from(String(value));
  if (chars.length <= maxChars) return String(value);
  return maxChars === 1 ? '…' : `${chars.slice(0, maxChars - 1).join('')}…`;
}

export function fencedLine(lead, recalled, maxChars) {
  const inner = sanitizeUntrustedText(String(recalled ?? '').replace(/[«»]/g, ''));
  const budget = Math.max(maxChars - Array.from(String(lead)).length - 2, 1);
  return `${lead}«${truncateCodePoints(inner, budget)}»`;
}

export function formatRecalledObservationLine(tag, observation, now, maxChars) {
  const date = now.toISOString().slice(0, 10);
  const title = sanitizeUntrustedText(observation.title ?? '');
  const subtitle = sanitizeUntrustedText(observation.subtitle ?? '');
  const fact = sanitizeUntrustedText((observation.facts ?? [])[0] ?? '');
  const headline = [title, subtitle].filter(Boolean).join(': ');
  const detail = [headline, fact].filter(Boolean).join('. ');
  const lead = `- ${date} ${tag} ${sanitizeUntrustedText(observation.type)}`;
  return detail ? fencedLine(`${lead} — `, detail, maxChars) : lead;
}
