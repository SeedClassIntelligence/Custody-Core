import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * Who, among the people of a workspace, is making this request. A member acts as the workspace (every record belongs to its owner), so the
 * records they cause would otherwise all say "the owner did this". While a member's request runs, this holds who they really are, and the
 * functions that write records add it to what they write (`acting_member`), inside the hashed record, so it cannot be changed later.
 * The owner's own actions are written exactly as before.
 */
export interface ActingMember {
  id: string;
  email: string;
  role: string;
}

const store = new AsyncLocalStorage<ActingMember>();

export const actingMember = (): ActingMember | undefined => store.getStore();

/** Adds who really acted, when a member (not the owner) did. Returns the payload unchanged otherwise. */
export function withActing<T extends Record<string, unknown>>(payload: T): T | (T & { acting_member: { id: string; email: string } }) {
  const m = store.getStore();
  if (!m || 'acting_member' in payload) return payload;
  return { ...payload, acting_member: { id: m.id, email: m.email } };
}

/** Runs the rest of the request with the member known. Put after the login step; a no-op for the owner. */
export function runAsMember(req: Request, res: Response, next: NextFunction) {
  const c = res.locals.creator as { memberId?: string; email: string; role: string } | undefined;
  if (c?.memberId) return store.run({ id: c.memberId, email: c.email.toLowerCase(), role: c.role }, () => next());
  next();
}
