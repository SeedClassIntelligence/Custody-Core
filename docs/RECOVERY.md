# Recover your work

Open the project's backup page. Each recovery point shows which copy was checked and when. **Check now** runs the check again. A server copy and an owner copy are separate. Automatic owner copies start only after setup.

## Take a copy with you

- **Save offline copy** downloads a readable Git bundle. Keep it on a private drive. It contains code and history. Compare its SHA-256 with the fingerprint in Custody before using it. On Windows you can use `Get-FileHash .\project.bundle`.
- **Save locked copy** downloads an encrypted file. Retain the matching vault key separately, including older keys for previous backups. Keep the recovery software and dependencies available offline. Never send a key to an assistant.
- For a local folder, use the encrypted .ccfiles download and save its passphrase separately. Choose **Save offline recovery tool** in the installed app and save the HTML file alongside your backups. Open it in your browser, select the encrypted copy, enter its passphrase and choose the files you want. It works offline. These browser copies are separate from the scheduled repository backups.

## Recover without the server

1. For a locked Git backup, use the [vault tool](VAULT.md) in an offline copy of this release with dependencies installed and the matching key in its environment. Run `npm run vault -- decrypt project.bundle.locked project.bundle`. It needs no running server or database. Skip this step for a readable Git bundle.
2. With Git installed, run `git clone project.bundle recovered` in a new directory. For a restore point the branch is named recovery. For a door snapshot with several branches, use `git branch -a` inside the clone to see the available versions and switch to the one you need.
3. Review the recovered files before publishing. A bundle includes the saved commit and its history. It excludes uncommitted work, separately hosted large files, submodule contents, issues, repository settings and sign-in credentials.

## Configure automatic copies

Set a persistent absolute `BACKUP_DIR` and a stable vault key. Apply migration 029 before deploying. For one owner per installation, set `OWNER_BACKUP_CREATOR_ID` to the workspace owner's creator UUID and `OWNER_BACKUP_DIR` to an existing, private directory on a separately mounted drive. The server account needs write access and support for hard links. Keep separate versioned or offline copies in case the server loses access or is compromised.

On the next scheduled check Custody verifies the original fingerprint and writes only encrypted copies. Missing mounts are never created. A missing or damaged server file can be rebuilt from a matching encrypted owner copy. A damaged owner file is preserved for inspection. Move it aside after investigation and choose **Check now** to recreate it from a valid server copy. After rotating vault keys, retain historical keys until all independent copies have been replaced and checked. Scheduled checks run in small batches, normally daily with failures due again in five minutes. A stopped worker leaves the check due. Access expiration runs independently.

If protection setup stops after GitHub has created a rule, reopen Code Home. Custody checks the saved request against the applied rule and records the result. An unconfirmed rule keeps delivery blocked. A retry requires an explicit owner action. Recovery never repeats a merge, push or deletion.

To disable automatic export, unset both owner settings. Existing files remain. Preserve all backup files, keys and receipts when rolling back a release. Do not drop the verification table or remove a scope already in use.
