type SqlValue = string | number | null;

export interface WhereClause {
  sql: string;
  params: SqlValue[];
}

const COLUMNS = new Set([
  'sqlite_id', 'doc_type', 'project', 'merged_into_project', 'platform_source', 'created_at_epoch',
]);

const COMPARISONS: Record<string, string> = {
  $eq: '=', $ne: '<>', $gt: '>', $gte: '>=', $lt: '<', $lte: '<=',
};

function field(key: string): string {
  return COLUMNS.has(key) ? key : `json_extract(meta, '$."${key.replace(/"/g, '')}"')`;
}

function scalar(value: unknown): SqlValue {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number') return value;
  throw new Error(`Unsupported metadata filter value: ${JSON.stringify(value)}`);
}

function condition(key: string, expected: unknown): WhereClause {
  const column = field(key);
  if (expected === null || typeof expected !== 'object' || Array.isArray(expected)) {
    return { sql: `${column} = ?`, params: [scalar(expected)] };
  }
  const parts: WhereClause[] = [];
  for (const [operator, operand] of Object.entries(expected)) {
    if (operator === '$in' || operator === '$nin') {
      if (!Array.isArray(operand)) throw new Error(`${operator} needs a list`);
      if (operand.length === 0) {
        parts.push({ sql: operator === '$in' ? '0' : '1', params: [] });
        continue;
      }
      const marks = operand.map(() => '?').join(', ');
      parts.push({ sql: `${column} ${operator === '$in' ? 'IN' : 'NOT IN'} (${marks})`, params: operand.map(scalar) });
    } else if (COMPARISONS[operator]) {
      parts.push({ sql: `${column} ${COMPARISONS[operator]} ?`, params: [scalar(operand)] });
    } else {
      throw new Error(`Unsupported metadata filter operator: ${operator}`);
    }
  }
  return join(parts, 'AND');
}

function join(parts: WhereClause[], glue: 'AND' | 'OR'): WhereClause {
  if (parts.length === 0) return { sql: '1', params: [] };
  return { sql: `(${parts.map(part => part.sql).join(` ${glue} `)})`, params: parts.flatMap(part => part.params) };
}

export function buildWhere(where: unknown): WhereClause {
  if (where === undefined || where === null) return { sql: '1', params: [] };
  if (typeof where !== 'object' || Array.isArray(where)) throw new Error('A metadata filter must be an object');
  const parts: WhereClause[] = [];
  for (const [key, value] of Object.entries(where)) {
    if (key === '$and' || key === '$or') {
      if (!Array.isArray(value)) throw new Error(`${key} needs a list`);
      parts.push(join(value.map(buildWhere), key === '$and' ? 'AND' : 'OR'));
    } else if (key.startsWith('$')) {
      throw new Error(`Unsupported metadata filter operator: ${key}`);
    } else {
      parts.push(condition(key, value));
    }
  }
  return join(parts, 'AND');
}
