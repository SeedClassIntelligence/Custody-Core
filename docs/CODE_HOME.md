# Manage your work in Code Home

Open the project, choose **Code Home** and select the repository. These controls are for the project owner. The main version is the copy people receive when they open your project. Working branches hold changes separately.

## Before you switch on protection

An administrator connects the [GitHub App](GITHUB_APP_SETUP.md) once and accepts any new permissions. The repository needs GitHub rulesets, merge commits and a GitHub Actions test that runs on both proposed changes and the main version. Check that the same job name runs on both. Selecting a job that only runs after merging can block every proposal.

1. **Protection** shows the current version, its tests and the rules GitHub reports. Passing tests alone do not prevent a direct edit.
2. Choose a successful test, select **Protect my code** and read the confirmation. The new rule requires a pull request (a proposed change), up-to-date work, resolved review conversations and the selected test. It blocks deleting or rewriting the main branch and has no bypass list. Existing restrictions still apply.
3. Check the result. Code Home reads the rules back. If the saved protections change, it pauses delivery and offers repair. Refresh to check again. A GitHub administrator can still edit the underlying rules.

The rule does not require a second GitHub reviewer. The owner makes the final decision inside Code Home. Someone with sufficient GitHub permissions can still merge a qualifying proposal outside Custody Core. Use **Access** to review which collaborators can write or administer the repository. This list does not cover every installed app or credential.

## Review work or restore files

- For an agent, approve its evidence in Work Sessions first. With protection enabled, this opens a proposal. Your main version stays where it is.
- In **Review changes**, read the file summary, inspect the changes and check the tests. Some previews are partial. Wait if anything is missing. A retry runs a verified failed GitHub Actions job for the same in-repository proposal and can consume billed minutes. It needs Actions write permission.
- **Approve and merge** asks for confirmation and rechecks the version and tests. Rejecting closes the proposal. For an approval tied to a session, the server also checks its evidence and authorization again before merging.
- In **Recover**, select the version whose files you want back. With protection enabled, review the restore just like any other change. A completed restore adds history and preserves the intervening versions. On an unprotected repository, approvals and restores can still update the main version directly.
- If a response is interrupted or the merge cannot be verified, inspect history and refresh the review before trying again. A remote operation may already have succeeded.

## Clear out working branches

**Clean up** keeps protected branches and branches in use by open reviews or active work. For work already included in the main version, you can remove its branch. Otherwise **Archive and remove** saves a tag at the exact version, verifies that tag, then removes the branch only if it still points to the same commit. Archiving leaves that work out of the main version. Keep the branch if you plan to continue working on it.

Automatic cleanup is a separate repository-wide option for eligible branches after future merges.

## Verification

The protected scenario in `tests/promotion.test.ts` uses real Git, the HTTP service, PostgreSQL and a local stand-in for GitHub and its test results. Run it with the project's test database and scanner set up using `npx vitest run tests/promotion.test.ts -t "Code Home|record still verifies"`. The panel tests are in `tests/code_home.test.tsx`. Before rollout, verify the installed App, rule creation, test reporting, merge and recovery on a disposable GitHub repository with the actual workflow.
