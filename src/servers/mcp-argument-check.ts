// Checks a tool call against the tool's own declared input schema before the
// call goes anywhere, so a mistyped argument is named back to the agent
// instead of reaching the worker and coming back as an empty result.
// Only the top-level properties a tool declares are checked.

import { logger } from '../utils/logger.js';

interface PropertySchema {
  type?: string | string[];
  enum?: unknown[];
  minimum?: number;
  format?: string;
  oneOf?: PropertySchema[];
}

interface ToolInputSchema {
  properties?: Record<string, PropertySchema>;
}

const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;

function describe(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(JSON.stringify(value) ?? value);
}

function problemWith(name: string, value: unknown, schema: PropertySchema): string | null {
  if (schema.oneOf) {
    return schema.oneOf.some(option => problemWith(name, value, option) === null)
      ? null
      : `Argument "${name}" has the wrong form; got ${describe(value)}.`;
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length > 0 && !types.some(type => matchesType(value, type))) {
    return `Argument "${name}" must be ${types.map(article).join(' or ')}; got ${describe(value)}.`;
  }
  if (schema.enum && !schema.enum.includes(value)) {
    return `Argument "${name}" must be one of ${schema.enum.map(describe).join(', ')}; got ${describe(value)}.`;
  }
  if (schema.minimum !== undefined && Number(value) < schema.minimum) {
    return `Argument "${name}" must be ${schema.minimum} or more; got ${describe(value)}.`;
  }
  if (schema.format === 'date-time' && Number.isNaN(Date.parse(String(value)))) {
    return `Argument "${name}" must be a date such as 2026-10-26 or 2026-10-26T09:00:00Z; got ${describe(value)}.`;
  }
  return null;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    // Some clients send numbers as text; "10" is accepted, "abc" is not.
    case 'number': return (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && NUMERIC_TEXT.test(value.trim()));
    case 'integer': return matchesType(value, 'number') && Number.isInteger(Number(value));
    case 'boolean': return typeof value === 'boolean' || value === 'true' || value === 'false';
    case 'string': return typeof value === 'string';
    case 'array': return Array.isArray(value);
    case 'object': return value !== null && typeof value === 'object' && !Array.isArray(value);
    case 'null': return value === null;
    default: return true;
  }
}

function article(type: string): string {
  return type === 'integer' ? 'a whole number' : type === 'array' ? 'a list' : type === 'null' ? 'null' : `a ${type}`;
}

/** The first problem with these arguments, worded for the agent, or null when they fit. */
export function findArgumentProblem(inputSchema: unknown, args: Record<string, unknown>): string | null {
  const schema = inputSchema as ToolInputSchema | undefined;
  if (!schema) return null;
  // Missing arguments are left to each tool, which already says what it needs.
  for (const [name, property] of Object.entries(schema.properties ?? {})) {
    const value = args[name];
    if (value === undefined || value === null) continue;
    const problem = problemWith(name, value, property);
    if (problem) {
      logger.debug('SYSTEM', 'Tool argument refused before it was sent', { argument: name });
      return problem;
    }
  }
  return null;
}
