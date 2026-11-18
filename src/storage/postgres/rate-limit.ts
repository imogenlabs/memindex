import type { PostgresQueryable } from './utils.js';

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  windowStart: Date;
}

export class PostgresRateLimitRepository {
  constructor(private readonly client: PostgresQueryable) {}

  async hit(input: { subjectId: string; windowStart: Date; limit: number }): Promise<RateLimitResult> {
    const res = await this.client.query<{ count: string }>(
      `INSERT INTO rate_limit_counters (subject_id, window_start, count)
       VALUES ($1, $2, 1)
       ON CONFLICT (subject_id, window_start)
       DO UPDATE SET count = rate_limit_counters.count + 1
       RETURNING count`,
      [input.subjectId, input.windowStart],
    );
    const count = Number(res.rows[0]?.count ?? 0);
    return { allowed: count <= input.limit, count, limit: input.limit, windowStart: input.windowStart };
  }
}
