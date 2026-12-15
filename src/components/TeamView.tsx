import React, { useCallback, useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { InviteRole, Member, ProjectEntry, Team, Usage, fetchTeam, fetchUsage, inviteMember, removeMember, setMemberProjects, setMemberRole } from '../utils/teamApi';

export interface ProjectChoice {
  id: string;
  name: string;
}

const ROLE_TEXT: Record<string, string> = { owner: 'Owner', admin: 'Admin', viewer: 'Can view', projects: 'Specific projects' };
const ROLE_HELP: Record<string, string> = {
  admin: 'Can do everything the owner can, in every project: share, approve, restore, connect agents.',
  viewer: 'Can look at every project, but cannot change anything or download backups.',
  projects: 'Can only see the projects you choose, each as "Can view" or "Admin". Nothing else in the workspace.'
};

/** What each project is set to: '' (no access, or the default), 'viewer' or 'admin'. */
type Choice = Record<string, '' | 'viewer' | 'admin'>;
const toChoice = (entries: ProjectEntry[]): Choice => Object.fromEntries(entries.map((e) => [e.project_id, e.role]));
/** For "specific projects" every project with an access is an entry; for a viewer only the projects they are admin of are. */
const toEntries = (role: 'viewer' | 'projects', c: Choice): ProjectEntry[] =>
  Object.entries(c).filter(([, v]) => (role === 'projects' ? v !== '' : v === 'admin')).map(([project_id, v]) => ({ project_id, role: v as 'admin' | 'viewer' }));

/** One line per project. `canGrantAdmin` is the owner's: others can see an admin grant but not change it. */
const ProjectAccess: React.FC<{ projects: ProjectChoice[]; role: 'viewer' | 'projects'; value: Choice; onChange: (c: Choice) => void; canGrantAdmin: boolean }> = ({ projects, role, value, onChange, canGrantAdmin }) => (
  <div className="space-y-1">
    {projects.length === 0 && <p className="text-zinc-500">There are no projects yet.</p>}
    {projects.map((p) => {
      const v = value[p.id] ?? '';
      const locked = !canGrantAdmin && v === 'admin';
      return (
        <label key={p.id} className="flex items-center justify-between gap-2 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5">
          <span className="text-zinc-200 break-words min-w-0">{p.name}</span>
          <select aria-label={`Access to ${p.name}`} disabled={locked} value={v} onChange={(e) => onChange({ ...value, [p.id]: e.target.value as Choice[string] })} className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200 shrink-0">
            {role === 'projects' ? <option value="">No access</option> : null}
            <option value={role === 'projects' ? 'viewer' : ''}>Can view</option>
            {(canGrantAdmin || v === 'admin') && <option value="admin">Admin of this project</option>}
          </select>
        </label>
      );
    })}
  </div>
);

const Row: React.FC<{ m: Member; team: Team; projects: ProjectChoice[]; onChanged: () => void }> = ({ m, team, projects, onChanged }) => {
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState<Choice>(() => toChoice(m.projects));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = team.me.role;
  const canManage = (mine === 'owner' || mine === 'admin') && m.role !== 'owner' && (m.role !== 'admin' || mine === 'owner');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setConfirming(false);
      setEditing(false);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const name = (id: string) => projects.find((p) => p.id === id)?.name ?? 'a project';
  const summary =
    m.role === 'projects'
      ? m.projects.length === 0
        ? 'No projects yet'
        : m.projects.map((e) => `${name(e.project_id)} (${e.role === 'admin' ? 'admin' : 'view'})`).join(', ')
      : m.role === 'viewer' && m.projects.length > 0
        ? `All projects; admin of ${m.projects.map((e) => name(e.project_id)).join(', ')}`
        : '';
  const roleOptions: InviteRole[] = mine === 'owner' ? ['admin', 'viewer', 'projects'] : ['viewer', 'projects'];
  return (
    <li className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm text-zinc-100 font-medium break-words">{m.display_name || m.email}</div>
          <div className="text-xs text-zinc-500 break-all">
            {m.display_name ? `${m.email} · ` : ''}
            {m.status === 'invited' ? 'invited, has not signed in yet' : m.joined_at ? `joined ${new Date(m.joined_at).toLocaleDateString()}` : ''}
          </div>
          {summary && <div className="text-xs text-zinc-400 mt-0.5 break-words">{summary}</div>}
        </div>
        <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border border-zinc-700 text-zinc-300 bg-zinc-900">{ROLE_TEXT[m.role]}</span>
      </div>
      {canManage && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="flex items-center gap-1.5 text-zinc-400">
            Role
            <select aria-label={`Role of ${m.email}`} disabled={busy} value={m.role} onChange={(e) => run(() => setMemberRole(m.id, e.target.value as InviteRole))} className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200">
              {roleOptions.map((r) => (
                <option key={r} value={r}>
                  {ROLE_TEXT[r]}
                </option>
              ))}
            </select>
          </label>
          {m.role !== 'admin' && (
            <button onClick={() => (setChoice(toChoice(m.projects)), setEditing(!editing))} className="text-indigo-300 hover:text-indigo-200">
              {editing ? 'Cancel' : 'Project access'}
            </button>
          )}
          {confirming ? (
            <span className="flex items-center gap-2 text-zinc-300">
              They lose access straight away.
              <button disabled={busy} onClick={() => run(() => removeMember(m.id))} className="text-rose-300 font-semibold">
                Remove them
              </button>
              <button onClick={() => setConfirming(false)} className="text-zinc-400">
                Cancel
              </button>
            </span>
          ) : (
            <button onClick={() => setConfirming(true)} className="text-rose-300 hover:text-rose-200">
              Remove
            </button>
          )}
        </div>
      )}
      {editing && m.role !== 'admin' && (
        <div className="space-y-2 text-xs border-t border-zinc-800 pt-3">
          <ProjectAccess projects={projects} role={m.role as 'viewer' | 'projects'} value={choice} onChange={setChoice} canGrantAdmin={mine === 'owner'} />
          <button disabled={busy} onClick={() => run(() => setMemberProjects(m.id, toEntries(m.role as 'viewer' | 'projects', choice)))} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold px-3 py-1.5 rounded-lg">
            Save access
          </button>
        </div>
      )}
      {error && <div className="text-xs text-rose-300" role="alert">{error}</div>}
    </li>
  );
};

export const TeamView: React.FC<{ projects?: ProjectChoice[] }> = ({ projects = [] }) => {
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('viewer');
  const [choice, setChoice] = useState<Choice>({});
  const [busy, setBusy] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchTeam().then((t) => (setTeam(t), setError(null))).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    fetchUsage().then(setUsage).catch(() => setUsage(null)); // a nicety: the page works without it
  }, []);

  const mine = team?.me.role;
  const canInvite = mine === 'owner' || mine === 'admin';
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      const entries = role === 'admin' ? undefined : toEntries(role, choice);
      const out = await inviteMember(email.trim(), role, entries && entries.length ? entries : role === 'projects' ? [] : undefined);
      setNotice(`${out.member.email} is invited. Tell them to sign in at ${window.location.origin}/app/ with that exact email address; they join automatically. Custody Core does not send emails yet.`);
      setEmail('');
      setChoice({});
      load();
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const inviteRoles: InviteRole[] = mine === 'owner' ? ['viewer', 'projects', 'admin'] : ['viewer', 'projects'];

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-white flex items-center gap-2">
          <Users className="w-5 h-5 text-indigo-400" /> Team
        </h2>
        <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
          The people who work in this workspace, and which projects each can reach. Everything they do is recorded under their own name. Agents and outside developers are separate: connect them under Agents and Share.
        </p>
      </div>
      {usage && (
        <p aria-label="What this workspace uses" className="text-xs text-zinc-400">
          In use: {usage.projects.used} of {usage.projects.limit} projects, {usage.repositories.used} of {usage.repositories.limit} repositories, {usage.doors.used} of {usage.doors.limit} open doors.
        </p>
      )}
      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded p-3" role="alert">{error}</div>}
      {team && !canInvite && <p className="text-xs text-zinc-400 bg-zinc-900 border border-zinc-800 rounded-lg p-3">You can see the team but not change it. Ask an admin.</p>}
      <ul className="space-y-2">{team?.members.map((m) => <Row key={m.id} m={m} team={team} projects={projects} onChanged={load} />)}</ul>
      {team && canInvite && (
        <form onSubmit={invite} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3 text-xs">
          <div className="font-semibold text-zinc-200">Invite someone</div>
          <label className="block space-y-1">
            <span className="text-zinc-400">Their email address</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100" />
          </label>
          <fieldset className="space-y-1.5">
            <legend className="text-zinc-400">What can they do?</legend>
            {inviteRoles.map((r) => (
              <label key={r} className={`flex items-start gap-2 border rounded-lg px-3 py-2 cursor-pointer ${role === r ? 'border-indigo-500 bg-indigo-950/30' : 'border-zinc-800 bg-zinc-950'}`}>
                <input type="radio" name="role" checked={role === r} onChange={() => (setRole(r), setChoice({}))} className="mt-0.5" />
                <span>
                  <span className="block text-zinc-100">{ROLE_TEXT[r]}</span>
                  <span className="block text-zinc-400">{ROLE_HELP[r]}</span>
                </span>
              </label>
            ))}
            {mine === 'admin' && <p className="text-zinc-500">Only the owner can invite another admin, or make someone admin of a project.</p>}
          </fieldset>
          {role !== 'admin' && (
            <div className="space-y-1.5">
              <div className="text-zinc-400">{role === 'projects' ? 'Which projects?' : 'Admin of a particular project? (optional)'}</div>
              <ProjectAccess projects={projects} role={role} value={choice} onChange={setChoice} canGrantAdmin={mine === 'owner'} />
            </div>
          )}
          {formError && <div className="text-rose-300" role="alert">{formError}</div>}
          {notice && <div className="text-emerald-300" role="status">{notice}</div>}
          <button disabled={busy || !email.trim()} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold px-4 py-2 rounded-xl">
            {busy ? 'Inviting...' : 'Invite'}
          </button>
        </form>
      )}
    </div>
  );
};

export default TeamView;
