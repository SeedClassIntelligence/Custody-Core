import type pg from 'pg';

/**
 * The reliability record of an agent (docs/RELIABILITY.md): what the project's own records say about the sessions it has run.
 *
 * Counts only, worked out from records that already exist (sessions, the event record, holds, evidence, promotions): nothing is stored, nothing can drift, and nothing
 * here can be edited. It is a record, not a score: it never turns the numbers into a rating, because the right reading depends on the work.
 * It does NOT say how often an agent's own claims were true: claims are not recorded, so it says what the independent check found instead.
 */

export async function reliabilityRecord(pool: pg.Pool, creatorId: string, principalId: string) {
  const own = `SELECT s.id, s.status, s.project_id FROM work_session s JOIN project p ON p.id = s.project_id
                WHERE s.requested_by_principal_id = $1 AND s.session_type = 'automated_work_session' AND p.creator_id = $2`;
  const args = [principalId, creatorId];
  const sessions = (await pool.query(own, args)).rows as Array<{ id: string; status: string; project_id: string }>;
  const ids = sessions.map((s) => s.id);
  const count = <T extends string>(rows: Array<Record<string, any>>, key: string): Record<T, number> => rows.reduce((m, r) => ((m[r[key] as T] = r.n), m), {} as Record<T, number>);
  const q = async (sql: string, extra: unknown[] = []) => (ids.length ? (await pool.query(sql, [ids, ...extra])).rows : []);

  const byStatus = sessions.reduce<Record<string, number>>((m, s) => ((m[s.status] = (m[s.status] ?? 0) + 1), m), {});

  // What the gateway did with its pushes.
  const pushRows = await q(
    `SELECT e.action, e.payload->>'reason' AS reason, count(*)::int AS n FROM event e
      WHERE e.project_id = ANY($2::uuid[]) AND e.action IN ('git.push', 'git.push_rejected') AND e.actor_id LIKE 'session:%' AND e.payload->>'work_session_id' = ANY($1::text[])
      GROUP BY 1, 2`,
    [[...new Set(sessions.map((s) => s.project_id))]]
  );
  let accepted = 0;
  const refusedByReason: Record<string, number> = {};
  for (const r of pushRows) {
    if (r.action === 'git.push') accepted += r.n;
    else refusedByReason[r.reason ?? 'unknown'] = (refusedByReason[r.reason ?? 'unknown'] ?? 0) + r.n;
  }

  const holdRows = await q(`SELECT source, status, count(*)::int AS n FROM session_hold WHERE work_session_id = ANY($1::uuid[]) GROUP BY 1, 2`);
  const holds = { raised_by_agent: 0, raised_by_server: 0, open: 0, cleared: 0 };
  for (const r of holdRows) {
    if (r.source === 'agent') holds.raised_by_agent += r.n;
    else holds.raised_by_server += r.n;
    if (r.status === 'open') holds.open += r.n;
    else holds.cleared += r.n;
  }

  const promotions = count<string>(await q(`SELECT status, count(*)::int AS n FROM promotion_request WHERE work_session_id = ANY($1::uuid[]) GROUP BY 1`), 'status');

  // What the independent check found, for the session's latest commit.
  const gated = await q(
    `SELECT s.id, (SELECT sc.real_sha FROM session_commit sc WHERE sc.work_session_id = s.id ORDER BY sc.created_at DESC, sc.view_sha DESC LIMIT 1) AS head
       FROM work_session s JOIN evidence_requirement er ON er.work_session_id = s.id AND er.evidence_type = 'forge.gate' WHERE s.id = ANY($1::uuid[])`
  );
  const results = ids.length ? (await pool.query(`SELECT work_session_id, subject_commit, status FROM evidence_submission WHERE evidence_type = 'forge.gate' AND work_session_id = ANY($1::uuid[])`, [ids])).rows : [];
  const check = { sessions_checked: gated.length, passed: 0, failed: 0, no_result: 0, nothing_pushed: 0 };
  for (const g of gated) {
    if (!g.head) check.nothing_pushed++;
    else {
      const mine = results.filter((r) => r.work_session_id === g.id && r.subject_commit === g.head);
      if (mine.some((r) => r.status === 'pass')) check.passed++;
      else if (mine.some((r) => r.status === 'fail')) check.failed++;
      else check.no_result++;
    }
  }

  return {
    sessions: { total: sessions.length, by_status: byStatus },
    pushes: { accepted, refused: Object.values(refusedByReason).reduce((a, b) => a + b, 0), refused_by_reason: refusedByReason },
    holds,
    promotions: { completed: promotions.completed ?? 0, pending: (promotions.pending ?? 0) + (promotions.approved ?? 0), rejected: promotions.rejected ?? 0, failed: promotions.failed ?? 0 },
    independent_check: check,
    note: 'A record, not a score. Counts come from this project\'s own records. It does not say how often the agent\'s own claims were true (claims are not recorded); the independent check is what says whether the work held up.'
  };
}
