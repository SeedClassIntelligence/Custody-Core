import { useCallback, useState } from 'react';

/**
 * The tabs, and which of them a person sees by default. "Simple view" is for owners who just want to share a project, keep its history,
 * connect an assistant and approve what it asks for; "All tools" adds the record, exports, integrations and the demo scenarios.
 * Hiding a tab never removes it: every tab still works, and a tab you are on stays visible in the bar.
 */
export interface NavItem {
  id: string;
  /** Shown in All tools. */
  label: string;
  /** Shown in Simple view, in plain words (defaults to `label`). */
  simpleLabel?: string;
  /** Part of Simple view. */
  simple: boolean;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', label: 'Project Home', simpleLabel: 'Project', simple: true },
  { id: 'library', label: 'Library', simple: true },
  { id: 'workspace', label: 'My Doors (developer)', simpleLabel: 'Shared with me', simple: true },
  { id: 'agents', label: 'Agents', simple: true },
  { id: 'team', label: 'Team', simple: true },
  { id: 'history', label: 'History', simple: true },
  { id: 'sessions', label: 'Work Sessions', simpleLabel: 'Approvals', simple: true },
  { id: 'integrations', label: 'Integrations', simple: false },
  { id: 'activity', label: 'Event Chain & Verification (Server)', simple: false },
  { id: 'backup', label: 'Mirror & Export', simple: false },
  { id: 'acceptance', label: 'Demo Scenarios (Spec Ref)', simple: false }
];

/** What the bar shows: the simple set, or everything; and, in Simple view, the tab you are on even if it is not in the set (so you can see where you are). */
export function visibleNav(simple: boolean, currentTab: string): Array<NavItem & { text: string }> {
  return NAV_ITEMS.filter((i) => !simple || i.simple || i.id === currentTab).map((i) => ({ ...i, text: simple ? (i.simpleLabel ?? i.label) : i.label }));
}

const STORAGE_KEY = 'custody-core.view';

/** The choice is remembered in this browser only (a convenience; nothing depends on it). Simple unless the person chose otherwise. */
export function readSimplePreference(storage: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(STORAGE_KEY) !== 'all';
  } catch {
    return true;
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function useSimpleView(): [boolean, (simple: boolean) => void] {
  const [simple, setSimple] = useState<boolean>(() => readSimplePreference());
  const set = useCallback((value: boolean) => {
    setSimple(value);
    try {
      safeStorage()?.setItem(STORAGE_KEY, value ? 'simple' : 'all');
    } catch {
      /* remembered for this visit only */
    }
  }, []);
  return [simple, set];
}
