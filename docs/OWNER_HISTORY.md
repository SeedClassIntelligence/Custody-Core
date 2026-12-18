# Sharing and history, for the owner

Two things most owners need first, without learning git or GitHub's settings.

## Share

The **Share** button (top right, whenever a project is open) asks for:

- **Who:** their email address.
- **What they can do:** *Can view* (look only) or *Can edit* (make changes; their changes stay on separate branches until you accept them).
- **For how long:** one week, one month, three months or one year. Access ends by itself, or sooner if you end it.
- Optionally which repositories (all are ticked), and a sentence about what they are helping with (it goes into the agreement they sign; default "Helping with <project>").

It then shows an invitation link, **once**, to send them. Underneath it is the same door as before: they sign an agreement with a key made on their own device, get their own credential, every fetch and push is recorded, and the door closes by itself. Nothing about the protection is weaker; the form just has fewer fields. The older **Open a Door** form is still on the project page for the detailed options (rights type, per-repository access).

## History and Restore

The **History** tab lists every version of a repository's main line, newest first, in plain words: what it was called, who made it, when, whether an automated assistant made it, and whether it was itself a restore. Opening a version shows which files it added, changed or removed.

**Restore this version** brings an earlier version's files back:

1. It asks first, says what will happen and that nothing is deleted, and warns if work is in progress (automated sessions or open shared accesses), because their changes may no longer fit.
2. The server makes a **new commit on top of the current one** whose files are exactly those of the chosen version, and pushes it as an ordinary fast-forward. No history is rewritten and no force-push is used. Every version, including the mistaken one, stays in the list.
3. **Undo** is the same action: restore the version that was current before. (The screen says so.)
4. The page sends the version it was showing as the current one (`expected_head`). If the project moved since, or two restores race, exactly one goes through and the other is told to reload; the branch is never overwritten.
5. It is recorded in the tamper-evident record as `repository.restored` (who, which version, the head before and after). Only the project's owner can do it.

The restore commit is authored in the owner's name with a placeholder address (no email is written into the repository), committed by "Custody Core", and carries a `Custody-Restored-From:` line, which is how the list knows it is a restore.

## Routes (owner login; not part of the integration API description)

- `GET /api/v1/projects/:id/repositories/:rid/history?limit=&skip=` → `{ repository, branch, head, versions[], has_more, in_flight }`
- `GET /api/v1/projects/:id/repositories/:rid/history/:commit` → `{ commit, message, files[], total_files }`
- `POST /api/v1/projects/:id/repositories/:rid/restore` `{ commit, expected_head, path? }` → `{ restored, previous_head, head }`; errors 400 `invalid`, 404, 409 `head_moved` / `already_this_version` / `push_refused`, 422 `not_a_version`, 502/503 `provider_unavailable`.

## Limits

- Restoring changes files only. It does not touch other branches, tags, issues, or the settings of the repository.
- Open an older version and choose **Restore only this file**, or choose **Restore this version** and tick **Restore just one file** to enter its path. Only regular files are supported. A conflict that would change another file blocks the restore.
- In **Files and folders**, open a verified encrypted copy and choose **Save this file** to recover one item without unpacking the entire folder.
- A repository whose history was rewritten on GitHub shows the history as GitHub now has it.
- History uses the default branch. Custody saves a verified restore point before applying a restore, promoting approved code, merging in Code Home or removing a branch. See [Recovery](RECOVERY.md).

Tests: `tests/history.test.ts` (against a local stand-in for GitHub holding a real git repository) and `tests/history_screens.test.tsx` (the screens, driven like a person).
