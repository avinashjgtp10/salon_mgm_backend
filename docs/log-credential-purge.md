# Removing credentials from historical logs

Until the redaction fix, a registration request that was missing `email`, `password` or `fullName` was logged with its
whole body. Search for the message `Register validation failed` in every place logs are kept.

## Where to look
- `logs/combined.log` on each server (dev, QA, production) and on developer machines, including rotated copies.
- Console output captured by the process manager or container runtime.
- SolarWinds / Papertrail, if `SOLARWINDS_LOG_TOKEN` is set.
- Backups and server snapshots that include any of the above.

## Steps
1. Deploy the fix first, so no new entries are written.
2. Limit who can read the old logs until they are cleaned.
3. Report: `npx ts-node --transpile-only scripts/purge-log-secrets.ts logs/combined.log logs/error.log`
4. Record which systems and date ranges are affected. Do not copy any password into the record.
5. Follow the retention process: get approval, keep anything under legal hold, then purge (`--apply` for files; use the
   provider's deletion or retention controls for SolarWinds and backups).
6. Ask affected users to reset their passwords, and sign them out. Match them by the email in the entry.
7. Rotate any API key, token or SMTP password found.
8. Run the report again and confirm it finds nothing.

## Also affected: refresh tokens in "Login error" entries
A duplicate-key database error quoted the refresh token (`error.detail`, `Key (token)=(...)`). The purge script finds
these too. A token stays usable until it expires or is revoked, so delete it from `refresh_tokens` or sign the user out.
