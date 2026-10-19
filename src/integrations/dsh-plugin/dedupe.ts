import type { MemObservation as Observation } from './types.js'

const comparable = (text: string): string => text.toLowerCase().replace(/\s+/gu, ' ').trim()

export function observationFingerprint(value: Observation): string {
  const fields = [value.title, value.subtitle, value.text, value.narrative].map(part => comparable(part ?? ''))
  const facts = (value.facts ?? []).map(comparable)
  return fields.some(Boolean) || facts.some(Boolean) ? JSON.stringify([...fields, facts]) : ''
}

export function dedupeObservations(records: ReadonlyArray<Observation>): Observation[] {
  const fingerprints = new Set<string>()
  return records.filter(record => {
    const fingerprint = observationFingerprint(record)
    if (!fingerprint) return true
    if (fingerprints.has(fingerprint)) return false
    fingerprints.add(fingerprint)
    return true
  })
}

export function dedupeRenderedTable(markdown: string): string {
  const rows = new Set<string>()
  return markdown.split('\n').filter(row => {
    // Only observation index rows have an id followed by time and content cells.
    if (!/^\|\s*#\d+\s*\|.*\|$/u.test(row)) return true
    const columns = row.slice(1, -1).split('|')
    if (columns.length < 5) return true
    const fingerprint = JSON.stringify(columns.slice(2).map(comparable))
    if (rows.has(fingerprint)) return false
    rows.add(fingerprint)
    return true
  }).join('\n')
}
