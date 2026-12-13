import React, { useCallback, useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { Member, Team, fetchTeam, inviteMember, removeMember, setMemberRole } from '../utils/teamApi';

const ROLE_TEXT: Record<string, string> = { owner: 'Owner', admin: 'Admin', viewer: 'Can view' };
const ROLE_HELP: Record<string, string> = {
  admin: 'Can do everything the owner can: share, approve, restore, connect agents.',
  viewer: 'Can look at everything, but cannot change anything or download backups.'
};

const Row: React.FC<{ m: Member; team: Team; onChanged: () => void }> = ({ m, team, onChanged }) => {
  const [confirming, setConfirming] = useState(false);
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
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm text-zinc-100 font-medium break-words">{m.display_name || m.email}</div>
          <div className="text-xs text-zinc-500 break-all">
            {m.display_name ? `${m.email} · ` : ''}
            {m.status === 'invited' ? 'invited, has not signed in yet' : m.joined_at ? `joined ${new Date(m.joined_at).toLocaleDateString()}` : ''}
          </div>
        </div>
        <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border border-zinc-700 text-zinc-300 bg-zinc-900">{ROLE_TEXT[m.role]}</span>
      </div>
      {canManage && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {mine === 'owner' || m.role === 'viewer' ? (
            <label className="flex items-center gap-1.5 text-zinc-400">
              Role
              <select
                aria-label={`Role of ${m.email}`}
                disabled={busy}
                value={m.role}
                onChange={(e) => run(() => setMemberRole(m.id, e.target.value as 'admin' | 'viewer'))}
                className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200"
              >
                {(mine === 'owner' ? ['admin', 'viewer'] : ['viewer']).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_TEXT[r]}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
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
      {error && <div className="text-xs text-rose-300" role="alert">{error}</div>}
    </li>
  );
};

export const TeamView: React.FC = () => {
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const load = useCallback(() => {
    fetchTeam().then((t) => (setTeam(t), setError(null))).catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const mine = team?.me.role;
  const canInvite = mine === 'owner' || mine === 'admin';
  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    setNotice(null);
    try {
      const out = await inviteMember(email.trim(), role);
      setNotice(`${out.member.email} is invited. Tell them to sign in at ${window.location.origin} with that exact email address; they join automatically. Custody Core does not send emails yet.`);
      setEmail('');
      load();
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-white flex items-center gap-2">
          <Users className="w-5 h-5 text-indigo-400" /> Team
        </h2>
        <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
          The people who work in this workspace. Everything they do is recorded under their own name. Agents and outside developers are separate: connect them under Agents and Share.
        </p>
      </div>
      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded p-3" role="alert">{error}</div>}
      {team && !canInvite && <p className="text-xs text-zinc-400 bg-zinc-900 border border-zinc-800 rounded-lg p-3">You can see the team but not change it. Ask an admin.</p>}
      <ul className="space-y-2">{team?.members.map((m) => <Row key={m.id} m={m} team={team} onChanged={load} />)}</ul>
      {team && canInvite && (
        <form onSubmit={invite} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3 text-xs">
          <div className="font-semibold text-zinc-200">Invite someone</div>
          <label className="block space-y-1">
            <span className="text-zinc-400">Their email address</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100" />
          </label>
          <fieldset className="space-y-1.5">
            <legend className="text-zinc-400">What can they do?</legend>
            {(['viewer', ...(mine === 'owner' ? ['admin'] : [])] as Array<'admin' | 'viewer'>).map((r) => (
              <label key={r} className={`flex items-start gap-2 border rounded-lg px-3 py-2 cursor-pointer ${role === r ? 'border-indigo-500 bg-indigo-950/30' : 'border-zinc-800 bg-zinc-950'}`}>
                <input type="radio" name="role" checked={role === r} onChange={() => setRole(r)} className="mt-0.5" />
                <span>
                  <span className="block text-zinc-100">{ROLE_TEXT[r]}</span>
                  <span className="block text-zinc-400">{ROLE_HELP[r]}</span>
                </span>
              </label>
            ))}
            {mine === 'admin' && <p className="text-zinc-500">Only the owner can invite another admin.</p>}
          </fieldset>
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
