import type pg from 'pg';

/** The workspace's projects with their repositories, newest first. `accessible` limits the list to those ids (a member limited to some projects); null is all. */
export async function listProjects(db: Pick<pg.Pool, 'query'>, creatorId: string, accessible: string[] | null = null) {
  const result = await db.query(
    `SELECT p.*,
      COALESCE(
        json_agg(
          json_build_object(
            'id', r.id,
            'full_name', r.full_name,
            'github_repo_id', r.github_repo_id,
            'default_branch', r.default_branch,
            'is_core', r.is_core,
            'locked_at', r.locked_at,
            'lock_checked_at', r.lock_checked_at,
            'lock_error', r.lock_error
          )
        ) FILTER (WHERE r.id IS NOT NULL), '[]'
      ) as repositories
     FROM project p
     LEFT JOIN repository r ON r.project_id = p.id
     WHERE p.creator_id = $1 AND ($2::uuid[] IS NULL OR p.id = ANY($2::uuid[]))
     GROUP BY p.id
     ORDER BY p.created_at DESC`,
    [creatorId, accessible]
  );
  return result.rows;
}
