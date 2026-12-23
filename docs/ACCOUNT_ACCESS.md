# Getting back into Custody Core

On the sign-in screen, use **Forgot password?** to choose a new password, or **Email me a sign-in link** to leave the password alone. Open the most recent message in a browser you trust. Check that the address on the password screen is yours. Never forward a sign-in link. The email route does not create an account.

After the first step, enter the authenticator code or choose a method you already set up. Under **Account security**, within ten minutes of verifying, you can do the following.

- Add a passkey using Windows Hello, a phone or a security key. Custody Core stores the public credential. The device verifies you locally. Email link plus passkey lets you sign in without typing a password or a six-digit code.
- Trust a private browser for 30 days. You still need a password or an email link on a new login. Sign-out leaves browser trust in place. Remove the entry from another verified device if you lose it. Removing a method invalidates access depending on it on the next protected request. It does not force independently verified sessions to sign out.
- Generate eight one-time recovery codes. Save them away from your phone. A new set replaces unused codes. After losing a phone, use one code after your first sign-in step, then add a passkey within 10 minutes. Recovery access lasts 30 minutes. Contact the operator to retire a lost authenticator. A trusted browser alone cannot register new methods.
- Check recovery history. A browser report of a saved password is labeled as such. A verified record confirms the integrity of the stored event chain, not independent confirmation of a password change by the email provider.

## Operations

Use the canonical HTTPS origin for passkeys. The default is https://custodycore.site. Set CUSTODY_PASSKEY_ORIGIN only when deploying another trusted origin, without a path or trailing slash. Set the Supabase Site URL to the dashboard path ending in /app/. Keep provider limits on email and preserve confirmation. No service role key or Supabase passkey setting is needed.

Migration 031 is additive. Apply through the normal migration runner with lockdown and roles. For an already provisioned service with a verified restricted database login, CUSTODY_DB_ROLE_PROVISIONED=1 validates that role instead of reapplying its password on each startup. Do not enable this flag for an unprovisioned database. Confirm connected database, healthy scheduler, working email delivery, and unauthenticated rejections before activating the rollout. To roll back, route traffic to the previous known working image and retain the new rows for investigation. The previous version supports authenticator verification only. Avoid cold-start password rewrites during rollback.
