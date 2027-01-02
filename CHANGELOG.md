# TokenBrake release notes

## 0.12.0-alpha.1

- Migrate v1/v2 ledgers to v3. Back up before first use and reinstall hooks.
- Rebuild bounded daily counters and timed usage when the clock changes. Preserve historical project IDs.
- Separate unknown rates from structural gaps and share transcript normalization.
- Resume polling after transient errors. Test installed command latency and the extracted Windows client path.

## 0.11.0-alpha.1 · local candidate

- Start the Windows launcher in local usage overview mode. Install no hooks on startup.
- Inspect repeated delegation inputs and daily usage spikes, with direct navigation to a relevant session.
- Use ephemeral duplicate matching and no persistent audit cache in overview mode.
- Include an English walkthrough using synthetic sessions.

## 0.10.0-alpha.1 · local candidate

- Preserve transcript warnings in the validated cache. Move console scans to a worker with cancellation.
- Detect loss of manually configured rules after hook use. Preview imports and policy migrations, and ignore inactive price changes for admission.
- Limit the amount of transcript work before each decision. Reinstall to update the Stop sampler.
- Add explicit backup expiration, optional WAL, separate hook diagnostics and a Windows build test gate.
- Back up the entire state directory before upgrading. Stop hooks first. Finish pending saves before downgrading. Previous versions do not understand the new policy commit table.
- This source build is newer than the public 0.7.3-alpha.1 release.

## Earlier releases

## Upgrade from 0.7.1

Stop hooks and back up the entire private state directory before running any ledger command. The first open upgrades SQLite schema 1 to 2. Older versions require the saved copy for rollback. Reinstall and restart Claude Code to register PostToolUse for delegation tools, Stop and SubagentStop. Check /hooks and doctor --live. The new samplers are experimental. They only read transcripts with observed usage rules enabled. Slots created before the upgrade lack input digests. New slots bind retries to the original tool and canonical input with a local HMAC.

## Upgrade from 0.4

1. Stop old hooks and sessions. Keep the old checkout and a private copy of the whole state directory. It defaults to ~/.tokenbrake and can be overridden with BRAKE_HOME. Use a trusted local filesystem with SQLite locking.
2. Run **node cli.cjs migrate --dry-run** to validate legacy slots and journal rows before writing. Review the file, session, grant and event counts. For existing data, run **node cli.cjs migrate --apply** once. Fresh installs do not need migration. Legacy snapshots, grants and JSONL decisions are imported in one transaction. A malformed ledger, unknown session schema or incomplete marker requires reconciliation before importing. A leftover active.lock is ignored. Older files stay untouched. An upgrade cannot reconstruct missing admissions. Legacy observed token totals may overlap the first new scan. Prefer migrating at a day boundary.
3. Reinstall the handler using the new stable script path. Restart Claude Code and inspect /hooks. Do not run both versions against the same state. To roll back, stop hooks and point the old checkout at the saved **pre-upgrade** directory, then reinstall. Post-upgrade events are not reverse-synced.
