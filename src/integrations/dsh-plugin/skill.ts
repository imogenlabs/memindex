export const memSearchSkill = {
  source: 'bundled',
  name: 'mem-search',
  description: 'Recall decisions, fixes, and context recorded during earlier work.',
  content: `# Recall earlier work

When an answer depends on work outside this conversation, look for recorded evidence.
Start with mem_search and a few distinctive words from the topic. Inspect the returned
headings and identifiers, then choose the records that can answer the question.
Open only those identifiers with mem_get_observations. Use mem_timeline when the events
before or after a chosen record matter. Broaden the query when the first results miss
the topic; an empty result is not evidence that the work never happened.

Search spans host platforms unless platformSource explicitly narrows it. Add a project
filter when the question is about one codebase. mem_context provides that project's
startup briefing. Use mem_save for a durable fact or decision the user wants retained;
do not save guesses as established facts. Cite the records that support your answer.
`,
} as const;
