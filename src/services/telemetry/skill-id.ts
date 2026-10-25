export const FIRST_PARTY_SKILL_IDS = [
  'agent-cost-report',
  'babysit',
  'cloud-sync',
  'design-is',
  'do',
  'handoff',
  'how-it-works',
  'knowledge-agent',
  'learn-codebase',
  'make-plan',
  'mem-search',
  'mode-creator',
  'oh-my-issues',
  'pathfinder',
  'screenpipe',
  'smart-explore',
  'standup',
  'timeline-report',
  'weekly-digests',
  'what-the',
  'wowerpoint',
] as const;

export type FirstPartySkillId = (typeof FIRST_PARTY_SKILL_IDS)[number];
export type SkillId = FirstPartySkillId | 'other';
export type SkillSource = 'first_party' | 'third_party';
export type SkillTrigger = 'tool' | 'prompt';

export type SkillClassification = {
  skill_id: SkillId;
  skill_source: SkillSource;
};

const FIRST_PARTY_SKILL_ID_SET: ReadonlySet<string> = new Set(FIRST_PARTY_SKILL_IDS);

const OTHER_SKILL: SkillClassification = {
  skill_id: 'other',
  skill_source: 'third_party',
};

export function classifySkillId(raw: unknown): SkillClassification {
  const token = normalizeSkillToken(raw);
  if (!token) return OTHER_SKILL;
  if (FIRST_PARTY_SKILL_ID_SET.has(token)) {
    return { skill_id: token as FirstPartySkillId, skill_source: 'first_party' };
  }
  return OTHER_SKILL;
}

export function skillNameFromToolInput(toolName: string, toolInput: unknown): unknown {
  if (toolName !== 'Skill') return undefined;
  if (!toolInput || typeof toolInput !== 'object') return undefined;
  return (toolInput as { skill?: unknown }).skill;
}

export function firstPartySkillFromSlashPrompt(prompt: unknown): FirstPartySkillId | null {
  if (typeof prompt !== 'string') return null;
  const trimmed = prompt.trimStart();
  if (!trimmed.startsWith('/')) return null;
  const token = trimmed.split(/\s/, 1)[0] ?? '';
  const classified = classifySkillId(token);
  if (classified.skill_source !== 'first_party') return null;
  return classified.skill_id as FirstPartySkillId;
}

function normalizeSkillToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let token = raw.trim().toLowerCase();
  if (!token) return null;
  token = token.replace(/^\/+/, '');
  const colon = token.lastIndexOf(':');
  if (colon !== -1) {
    token = token.slice(colon + 1).replace(/^\/+/, '');
  }
  return token || null;
}
