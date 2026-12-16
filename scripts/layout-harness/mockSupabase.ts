// Stand-in for src/auth/supabase: canned answers, so the real screens can be looked at in a real browser without a login.
const C = (n: number) => String(n).repeat(40).slice(0, 40);
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const PROJECT = '11111111-1111-4111-8111-111111111111';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const supabase = null;
export async function authFetch(input: string): Promise<Response> {
  const path = new URL(input, 'http://x').pathname;
  if (path.endsWith('/history')) {
    return json({
      repository: { id: 'r1', full_name: 'acme-corporation/a-really-long-repository-name-for-the-marketing-website' }, branch: 'main', head: C(1), has_more: true, in_flight: { sessions: 1, doors: 2 },
      versions: [
        { commit: C(1), short: 'aaaaaaa', summary: 'Restore version bbbbbbb', author: 'Olivia Owner', at: ago(1), is_current: true, restored_from: C(2), session_id: null },
        { commit: C(2), short: 'bbbbbbb', summary: 'Rewrite the checkout flow so that customers can pay with several different payment methods at the same time', author: 'Alexandra Montgomery-Featherstonehaugh', at: ago(30), is_current: false, restored_from: null, session_id: 's' },
        { commit: C(3), short: 'ccccccc', summary: 'Fix typo', author: 'Alice', at: ago(200), is_current: false, restored_from: null, session_id: null }
      ]
    });
  }
  if (/history\/[0-9a-f]{40}$/.test(path)) return json({ commit: C(2), message: 'm', total_files: 2, files: [{ change: 'changed', path: 'src/components/checkout/PaymentMethodSelector.tsx' }, { change: 'removed', path: 'a-very-long-file-name-that-keeps-going-and-going-without-any-spaces-at-all.html' }] });
  if (path === '/api/v1/agents') {
    return json({ agents: [
      { id: 'a1', name: 'Claude Code for a Project With a Rather Long Name', kind: 'claude-code', status: 'active', access: 'propose', project_ids: [PROJECT], created_at: ago(100), last_seen_at: ago(3), key_fingerprint: 'f'.repeat(64) },
      { id: 'a2', name: 'Cursor', kind: 'cursor', status: 'suspended', access: 'look_only', project_ids: [PROJECT], created_at: ago(100), last_seen_at: null, key_fingerprint: 'f'.repeat(64) }
    ] });
  }
  if (path.endsWith('/holds')) return json({ holds: [{ id: 'h1', work_session_id: 's1', source: 'agent', raised_by: { kind: 'agent', principal_id: 'p' }, reason: 'This touches the login code, which I was not asked to change, and two reasonable approaches differ in what they cost the user. Which should I take, and may I go ahead without a test for the old path?', subject_commit: null, status: 'open', created_at: ago(2), cleared_at: null, clear_note: null, cleared_by: null }] });
  if (path.endsWith('/work-sessions')) {
    return json({ work_sessions: [{ id: 's1', project_id: PROJECT, session_type: 'automated_work_session', status: 'requested', objective: 'Add a long descriptive objective to see how it wraps on a narrow screen without breaking the layout of the page', executor: { type: 'ai_assistant', display_name: 'Engine', model: 'model-with-a-long-name' }, access: { repository: 'read_and_push', allowed_read_paths: ['src/**'], allowed_write_paths: ['src/lib/very/deep/path/**'], prohibited_paths: ['.env'] }, evidence_requirements: [], created_at: ago(2) }] });
  }
  if (/\/work-sessions\/[^/]+\/(evidence|attribution|attestations|promotions)$/.test(path)) return json({ evaluation: { ready: false, commit: null, requirements: [] }, submissions: [], contributions: [], attestations: [], promotions: [] });
  if (path.endsWith('/site')) return json({ connected: true, connection: { account_id: 'a'.repeat(32), token_hint: 'wxyz' }, presets: [{ id: 'vite', label: 'Vite or React (npm run build, folder dist)', build_command: 'npm run build', output_dir: 'dist' }], site: { repository: 'acme-corporation/a-really-long-repository-name-for-the-marketing-website', pages_project: 'marketing-website-3f9a1c', production_branch: 'main', preset: 'vite', build_command: 'npm run build', output_dir: 'dist', root_dir: '', live: { address: 'https://marketing-website-3f9a1c-with-a-long-name.pages.dev', latest: { id: 'd', url: null, environment: 'production', stage: 'deploy', status: 'success', createdOn: null } }, live_error: null, domains: [{ name: 'www.a-very-long-domain-name-for-the-marketing-website-of-the-company.example.com', status: 'pending', validation: 'CNAME record not set' }] } });
  if (path.endsWith('/gate')) return json({ connected: false, ci: null, provable: false, evidence_type: 'forge.gate', max_age_seconds: 86400, workflow: 'name: custody-gate\n' });
  if (path.endsWith('/strict-protocol')) return json({ enabled: true, protocol_paths: ['**/.forge/**', 'forge.json', '**/.claude/**', '.github/workflows/**', 'CLAUDE.md', 'AGENTS.md'], effects: ['Automated sessions cannot read or write the protocol\'s own files (the paths listed here): they are added to every session\'s prohibited paths.', 'Outside developers\' pushes through a door are refused if they change those files.', 'If your CI is connected (see the check below), AI work cannot be promoted until your CI reports that the checks passed for that exact change.'] });
  if (path === '/api/v1/team') return json({ me: { role: 'owner', email: 'olivia.owner@example.com', display_name: 'Olivia Owner' }, mode: 'single', members: [{ id: 'o', email: 'olivia.owner@example.com', display_name: 'Olivia Owner', role: 'owner', status: 'owner', joined_at: ago(900), projects: [] }, { id: 'a', email: 'alexandra.montgomery-featherstonehaugh@example-company.com', display_name: 'Alexandra Montgomery-Featherstonehaugh', role: 'admin', status: 'active', joined_at: ago(300), projects: [] }, { id: 'v', email: 'new.person@example.com', display_name: null, role: 'viewer', status: 'invited', joined_at: null, projects: [] }, { id: 'l', email: 'limited.contractor.with.a.long.address@example-company.com', display_name: null, role: 'projects', status: 'active', joined_at: ago(50), projects: [{ project_id: '11111111-1111-4111-8111-111111111111', role: 'viewer' }, { project_id: 'p2', role: 'admin' }] }] });
  if (path === '/api/v1/webhook-endpoints') return json({ endpoints: [{ id: 'w1', name: 'CI', url: 'https://example.com/a/very/long/webhook/path/that/goes/on/and/on/and/on/forever', events: ['promotion.*', 'work_session.*'], status: 'active', deliveries: { pending: 0, delivered: 3, dead: 0 } }] });
  if (path === '/api/v1/attestation-authorities') return json({ authorities: [] });
  return json({});
}
export async function getAccessToken() {
  return null;
}
