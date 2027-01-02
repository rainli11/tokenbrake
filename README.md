# TokenBrake for Claude Code

**[Download published 0.11 Windows x64 ZIP (free)](https://github.com/rainli11/tokenbrake/releases/download/v0.11.0-alpha.1/TokenBrake-0.11.0-alpha.1-Windows-x64.zip)**

Extract the ZIP and open **TokenBrake.exe**. Click **Stop**, then **Demo** to try sample data without Claude Code. Live limits require Claude Code and a project hook. Desktop chat alone cannot verify them.

**0.12.0-alpha.1 · Source preview.** Use this for local visibility and a reminder to pause delegation. An agent with shell access can disable the hook or change its data. Client errors and timeouts may skip checks. Use provider controls for billing. Automated client checks use a synthetic local model. Run the manual release checklist before claiming live-provider behavior.

See the [0.12 release checklist](RELEASE-CHECKLIST.zh-CN.md) for automated gates and manual verification still required. Synthetic tests do not establish behavior with every live client or model.

**See which sessions use the most tokens, find repeated tool calls, and apply a local guardrail to future subagent delegations.** TokenBrake reads local Claude Code transcripts and builds an offline HTML report.

[Version history](CHANGELOG.md) · [中文快速上手](README.zh-CN.md) · [Give feedback](https://github.com/rainli11/tokenbrake/issues/new?template=feedback.md) · [MIT license](LICENSE)

## Upgrade to 0.12

Stop older hooks, back up the entire state directory, and reinstall after upgrading. The first writable open migrates ledger versions 1 and 2 to 3. Restore your backup before downgrading. Keep a single version per state directory.

New ledgers warn on unknown model prices. Known USD costs and other thresholds still apply. Set **missingPricePolicy** to **strict** or **warn** in limits.json. Otherwise an explicit meteringErrorPolicy takes priority and upgraded ledgers retain strict pricing. Structural gaps default to strict for the affected source and day. Missing model IDs can still block USD metering. The editor refuses to silently discard a rate already used today. Run **doctor --metering** and **bootstrap FILE --rescan** after correcting the source. Admitted retries keep their original slots.

Clock changes rebuild current-day calls from the last 48 hours and move recent timestamped usage in a transaction. Automatic processing is bounded to 5,000 rows per rebuild. For larger sets, pause hooks and use **doctor --repair**. For untimed historical observations restore the prior clock and rescan affected logs first. Historical project hashes are preserved. A new alias starts with its own count while the global cap stays in effect.

Scans support up to 50,000 sessions and 100,000 distinct identities per partition. Narrow the date range or select one project if a limit is reached. The Windows portable test uses the extracted runtime with a real Claude Code binary and a synthetic loopback model. A source-tree test cannot establish package behavior. Neither test verifies provider billing or production model behavior.

## First run

Open **TokenBrake.exe** on Windows or run **node cli.cjs ui --overview** from source and open the private loopback link. The first view checks the last 30 days of local logs across projects. It prefers the Claude Code log directory and falls back to Windows Desktop logs if that directory is absent. For a specific source use **ui --overview --logs "path/to/logs"**.

Select **Inspect session** to expand the session with the most repeated delegations, or the highest raw volume if there are no repeats. Identical parameters can be valid retries. Orange bars flag days above twice the preceding active-day average, after at least three earlier days. These are review prompts, not measured savings.

This view cannot install hooks or change budgets. It skips the persistent audit cache and uses temporary fingerprints. Close the browser tab and stop the launcher service when finished. Choose Demo for synthetic examples or Project for optional settings.

![English walkthrough with synthetic logs](assets/demo.gif)

## Windows x64 portable preview (0.11.0)

Extract the entire ZIP to a trusted permanent folder and run TokenBrake.exe. Usage opens automatically. Stop the service to change modes. The unsigned local guardrail cannot resist an agent with shell access. The launcher requires .NET Framework 4.8 and includes Node 24.15.0 in app. Verify provenance before running. Uninstall project hooks before moving the folder. Closing the launcher stops the console and leaves installed hooks active.

When the default Claude Code projects directory is absent, the console checks Windows Claude Desktop logs. Use --desktop to select them explicitly. The audit can span projects. A local check of seven Desktop logs matched independent raw token totals. They contained no delegations, so client enforcement and billing remain unverified.

Build on Windows with the extracted official Node archive and a fresh destination. To test a downloaded package, point the second command at its extracted app folder.

    python windows/build.py C:/node-v24.15.0-win-x64 C:/build/TokenBrake
    python tests/portable.py C:/build/TokenBrake/app

## Local management console (0.12 source build)

Use Node 24 from the extracted 0.12 source folder. To try the Chinese interface with synthetic data and disposable settings, run **node cli.cjs ui --demo**.

For a real project, run **node cli.cjs ui --project "/path/to/project"**. The console binds to IPv4 loopback, uses a random port and prints a private access link. Open the full link in your browser. Do not share it. If you reload, reopen the terminal link. Stop with Ctrl+C or let it expire after 30 idle minutes.

The project selects the hook target. The chart covers all default Claude Code logs unless you append **--logs "/path/to/file-or-folder"**. Use the budget tab to edit global and per-project daily calls, raw token and estimated USD limits, and exact model rates per million tokens. Empty thresholds disable individual rules. These settings affect every hooked project using the same BRAKE_HOME. Session grants remain CLI-only. Preview and confirm before changing settings. After applying, restart Claude Code and verify the hook. A configured handler alone does not prove live enforcement.

### Monitoring and price import

Switch between Chinese and English using the header. Some diagnostics keep their original language. The ledger bar warns at 80% and 100%. Optional polling every 10, 30 or 60 seconds pauses in hidden tabs. This keeps the console alive while visible. Stop with Ctrl+C. Rescan separately to update transcript charts.

Import JSON merges rates into your draft by exact model ID. Other models stay in place. Files are limited to 64 KiB and 200 models. Use [prices.example.json](prices.example.json) for the format. The illustrative array lists input, output, cache read and cache creation USD per million tokens. Preview and confirm to save. Export includes draft prices only.

### Daily budgets in the 0.12.0 preview

Run **npm run demo** or use Demo-Windows.cmd for the sandbox. The budget tab shows ledger usage and flags thresholds at 80%. Demo counts are synthetic. Preview changes before confirming. The editor preserves other fields and stores one prior configuration in limits.previous.json. It never installs hooks automatically. Pause delegations before changing rates. A filesystem replacement and SQLite commit cannot be made crash-atomic together. If interrupted, check the configuration and ledger basis using doctor before resuming.

The ledger now stores hashed model IDs for repricing. Saving rates in the UI revalues today's recorded messages. Previous days retain their original ledger amounts. Historical scans estimate the full window at current rates. If older messages lack model metadata, run **bootstrap FILE --rescan** for affected transcripts before enabling a USD cap, or wait for a new budget day. Missing exact prices can block new calls under strict mode.

## Try the demo

With Node.js 24, run this in the extracted source directory. No npm install, Claude account or hook setup required.

~~~sh
node cli.cjs scan --demo
~~~

Open the HTML file printed in your terminal. The **synthetic demo** shows 16 delegations across 5 sessions. Set the cap to 2 per session and 7 calls fall above it. The busiest session has 6 calls, including 3 repeats. These counts simulate a policy and do not measure savings.

![TokenBrake offline dashboard with synthetic Claude Code sessions and illustrative prices](dashboard.png)

| What do you want to do? | Where to start |
| --- | --- |
| Audit your last two weeks | Run `node cli.cjs scan 14` |
| Share a report with counts only | Run `node cli.cjs scan 14 --share-safe` |
| Test a cap without editing Claude settings | Run `node cli.cjs demo` |
| Limit Agent and Task calls | [Install and verify the hooks](#install-and-diagnose) |

**Upgrading?** [Back up your ledger before opening it](#upgrade-from-071).

Limit Agent and Task calls per session, project, day or burst. Optionally stop **future delegations** based on observed token volume or estimated API-equivalent cost. A new session resets the session cap. A single call can exhaust a budget. Workflow, direct API calls and running work are outside this guardrail. An agent with shell access can remove its own hook or alter its state.

Experimental · No third-party runtime dependencies · No outbound service calls. The optional management console uses a loopback HTTP server.

## Start here

Use **Node 24 LTS**. Hook execution and ledger commands require built-in node:sqlite (Node 22.13+ on the 22 line, or 24+ recommended). Node 20 remains supported for offline scan and replay without SQLite decision matching. Do not upgrade an active Node 20 hook in place.

From the extracted directory run:

~~~sh
node cli.cjs scan --demo
node cli.cjs replay sample.jsonl --all --json
node cli.cjs scan --desktop --all --share-safe
~~~

Open the timestamped HTML file printed by scan. When decision matching is unavailable the JSON admission, rejection and unmatched counts are null. The CSV leaves those entries blank. The demo uses fabricated events, dates and prices. It does not modify project settings. Scan defaults to ~/.claude/projects or CLAUDE_CONFIG_DIR/projects. On Windows --desktop discovers nested Claude and Claude-3p local-agent-mode-sessions directories. Explicit JSONL files and directories also work. The default window is 30 rolling days. Use --days 14 or --all (includes undated records). Replay uses the same engine without writing HTML.

## Health checks

Use an absolute BRAKE_HOME on a trusted filesystem. Existing relative configurations must point to the original state directory before restarting. Back up first. Windows transcript keys now fold case. A changed key can cause a first reread. Daily message maxima still deduplicate usage.

- Run **doctor --probe --json** in an installed project. Two synthetic requests run against a temporary ledger under the current Node executable. Inspect exit status, elapsed milliseconds, response validation and stderr bytes. The probe never executes code from project settings. Different installed Node paths produce a warning. Missing executables fail validation.
- Run **doctor --transcript /path/to/file.jsonl --json** for an opt-in 24-hour comparison. Possible tool renames are heuristic. Unmatched calls can predate installation. Inspect configurationOK, clientObserved and enforcement separately. A successful probe or observed decision cannot prove that the client honored a denial. lastDecision measures decision processing before commit, excluding client and startup time.
- History exposes decision codes. LIMIT_REACHED is reserved for actual quotas. For METERING_BACKLOG inspect doctor --metering for remaining bytes. Each retry advances bounded batches. Strict gaps affect new requests for the source and budget day. Observed volume spans all sources in that state directory. An admitted retry consumes no extra slot. New grants can bring cumulative extras to 99 per session.
- Scan and replay use read-only ledger access when available. They can write reports, a local fingerprint key and optional caches. A damaged ledger disables decision matching. Raw audit lines over 8 MiB are skipped with an oversized count. Desktop discovery checks up to eight levels. Daily observed tokens include input, output, cache reads and cache creation at equal weight. Choose dailyEstimatedUSD with exact rates for cost estimates.
- Hook failures before startup, missing client events and timeouts can still leave gaps. Use a provider-side spending limit.

Older installs should review the [migration notes](CHANGELOG.md) before changing runtimes.

## Install and diagnose

Keep TokenBrake in a stable directory. The installed hooks use the absolute paths to Node and cli.cjs. From that directory, replace "/path/to/project" with the trusted project you want to limit.

### 1. Preview

~~~sh
node cli.cjs install 2 --project "/path/to/project" --dry-run
~~~

Review the proposed settings file, runtime, state directory, session cap and sampler names. Preview checks configuration and ledger compatibility without creating the ledger or editing project settings. It cannot guarantee write access or that Claude will run the command.

### 2. Install and check

~~~sh
node cli.cjs install 2 --project "/path/to/project"
node cli.cjs doctor --project "/path/to/project" --probe
~~~

Restart Claude Code, check /hooks and make a real Agent request in that project. Then inspect the evidence.

~~~sh
node cli.cjs doctor --project "/path/to/project" --live
node cli.cjs history 7 --json
~~~

### Remove the hooks only when you want to stop limiting this project

~~~sh
node cli.cjs uninstall --project "/path/to/project"
~~~

Restart Claude Code again. Uninstall preserves history. To inspect a session or grant more calls, run **status --json** and **grant SESSION_ID 1** separately.

**Verify a real delegation before relying on protection.** Doctor checks the project handler, limits, ledger and recent evidence. --live requires a recorded event with PreToolUse, permission mode and transcript path fields for this project, after the latest settings write and within the last 24 hours, with matching cap and policy. It sends no request and cannot prove the client honored a denial. Check history after a deliberate test. Hook timeouts, disabled hooks, renamed tools, unsupported shells and failures to launch a shell can leave requests unprotected. Missing required IDs on matched requests deny delegation. No coverage for Workflow, direct API use or tasks already running. See [Claude Code hooks](https://code.claude.com/docs/en/hooks).

### What was tested

The Source-tree tests on Windows and Linux CI runners exercised Claude Code 2.1.325 against a synthetic model on loopback. TokenBrake was installed in a temporary project with a session cap of one. Two real Agent requests produced one ALLOW and one DENY. The next model request contained the refusal. The client test also reruns the task after uninstall to check for residual hooks. Run it with Python 3.12 and an absolute path to your Claude Code executable:

~~~sh
python tests/client.py "/path/to/claude"
~~~

The test runs the installed command hook, without sending a paid model request. The fixture uses isolated settings and a temporary working directory. A restricted Windows sandbox blocked Git Bash on our development machine. Claude exited successfully despite an empty ledger there. Always check local evidence. CI does not establish behavior in every desktop client, sandbox, fork or resumed subagent.

- **doctor --repair** makes a SQLite snapshot, rebuilds session counts from slots and reindexes. After changing timezone, reset, price table or project mapping it also rebuilds current-day call counts and preserves transcript cursors. Run with hooks stopped. Historical project hashes cannot be remapped. Prior usage may retain old attribution. It never discards an unreadable ledger.
- **config 2** prints a handler for manual merging. Install edits strict .claude/settings.local.json and preserves other handlers. Use **backups --project .** to list versions. **restore --original** selects the earliest available backup. **restore --id FILE --dry-run** previews a managed-cap change. Remove --dry-run to apply. Only managed settings are restored. Earliest records from older installations may postdate first use.
- **grant** accepts 1–99 extra session admissions and requires typed confirmation on a TTY. It does not lift shared limits or authenticate the human. Session IDs and tool IDs are hashed. Admitted retries share the original slot while retained. Downstream errors do not refund an admission.
- The CLI uses --json for scan, replay, doctor, status, history, limits, migration and maintenance. Diagnostics go to stderr. Check exit status for partial scans and unhealthy checks. Grant is interactive only.

## Limits and cost

Run **node cli.cjs limits** to locate limits.json. Copy only the rules you intend to enable from [limits.example.json](limits.example.json). Defaults are UTC midnight, no shared thresholds and no automatic GC. Example prices below are invented. Use your own exact model keys, contract prices and effective dates. Rates are USD per million tokens in this order: input, output, cache read, cache creation.

~~~json
{
  "timezone": "Asia/Shanghai",
  "dailyReset": "00:00",
  "projectIds": { "C:/work/app": "my-app" },
  "projectDailyCalls": 30,
  "globalDailyCalls": 100,
  "burst": { "calls": 5, "seconds": 60 },
  "dailyObservedTokens": 3000000,
  "dailyEstimatedUSD": 15,
  "prices": { "example-model": [3, 15, 0.30, 3.75] },
  "autoGC": false
}
~~~

Project IDs use the nearest explicit absolute path mapping, otherwise the nearest Git root, settings root or current working directory. Daily limits span hooked sessions sharing a state directory. The burst window is global. Use an IANA timezone. Avoid reset hours skipped or repeated by daylight saving. Check doctor --json before changing project IDs or reset time. A provider-side budget is the appropriate financial backstop.

Admission reads one incremental batch of up to 512 KiB and 256 distinct message IDs per attempt. Cursor conflicts can trigger retries. Longer lines wait for sampling or bootstrap. Reinstall to enable the asynchronous Stop sampler, which catches up in 4 MiB batches with up to 2048 message IDs, growing the buffer to 8 MiB for a single line. Larger lines are quarantined. Completed batches commit independently and survive interruption. Concurrent cursor advances trigger bounded retries. An unfinished JSON tail waits for the next append. Usage snapshots share per-field maxima by message ID and budget day across observed files. Reused IDs may undercount. Chart buckets use the configured timezone and reset. Session timestamps remain UTC. Dated audit messages use the same day and message ID. The first matching session receives the usage. Tool IDs remain scoped to a session. Undated rows are audit-only.

PostToolUse, Stop and SubagentStop attempt trailing reads, including agent_transcript_path when supplied. Missing events, buffered writes after the final event, unknown client behavior, edits before the cursor tail and unvisited transcripts can leave gaps. Run these commands with hooks stopped for large or repaired files.

~~~sh
node cli.cjs doctor --metering --json
node cli.cjs bootstrap /absolute/path/to/transcript.jsonl
node cli.cjs bootstrap /absolute/path/to/transcript.jsonl --rescan
~~~


Invalid limits disable optional cleanup and pricing for read-only diagnostics with a warning. Enforcement still refuses invalid configuration. Reports go to BRAKE_HOME/reports (default ~/.tokenbrake/reports). Shared JSON returns only the report basename. Use scan 14 for a 14-day scan or ./14 for a directory named 14.

Reports show raw component counts and the priced portion. A forecast extrapolates the recent mean of up to seven active days to 30 active days. Missing model prices suppress it. An orange warning marks raw daily volume over twice the preceding mean with at least three active comparison days. Estimates omit subscription terms, tiered discounts and provider-specific pricing. They are not invoices.

## Privacy and retention

- The ledger uses SQLite transactions with a 1.5-second busy timeout. Slots, counters and decisions commit together. A process may still exit after commit and before delivering its response. The ledger stores hashed identifiers, event metadata, counts and prices. It stores no tool inputs or chat text.
- Audit deduplicates messages and tools within each session. Duplicate input fingerprints use HMAC with a local random key and canonical JSON. An unwritable home can use an ephemeral key for uncached scans. Protect fingerprint.key, settings backups (which may contain secrets), reports and the database, including Windows ACLs.
- Use **--share-safe** to remove original session identifiers, project labels, precise dates, daily series, usage, costs, forecasts and fingerprints from HTML, CSV and JSON. Counts can still identify unusual work. Inspect before sharing. Terminal warnings may include paths. --names explicitly displays a project basename. --follow-symlinks is for trusted targets only.
- **--cache** maintains one validated normalized file per source path in cache-v3. Size, mtime and key changes invalidate it. Same-size rewrites with preserved timestamps may go unnoticed. --names disables caching. Timestamped HTML files are yours to manage.
- **gc --dry-run** previews pruning old sessions, decisions, usage, caches and backups. **gc 90 --apply** keeps at least two days of ledger data, retains caches for 14 days and preserves the earliest and ten newest backups. **clean 90 --apply** handles sessions only. Removing a session resets its slots. SQLite can reuse freed pages. Old migration files, repair snapshots and unknown files are retained. Legacy autoGC is accepted but inactive. Use explicit gc. Add --reports or --snapshots to include aged reports or repair snapshots. The newest snapshot is kept.
- Expand a session for the latest matching admission or denial per request. A gap may be missing history, different windows or a disabled hook. Simulated excess uses the selected scan window and cap, ignoring grants and prior activity. A repeated input is not necessarily waste.

## Development

Run npm run lint for syntax and local module cycle checks, npm run coverage on Node 24 for V8 coverage, npm test and python test.py (or py test.py), npm run perf for 1,000,000 requests under a 128 MiB V8 old-space cap, and npm run hot for cold/warm transcript processing with 100,000 decisions. The latter excludes Node startup. See .github/workflows/test.yml for the platform matrix.

OpenAI Codex generated the implementation, tests and documentation. Independent review is welcome. Use synthetic examples in issues and keep real configuration and transcripts private.

### Before enabling a usage budget

The console preview checks cursor positions and file sizes for up to 100 transcripts in the selected log source. Its pending byte count is an estimate. New files, partial writes, and undetected format changes may still affect enforcement. The preview makes no ledger or policy changes.

For a known transcript with pending data, run **node cli.cjs bootstrap "/path/to/session.jsonl" --json** and preview again. A partial tail should be retried after the client finishes writing. For a damaged complete record, inspect **doctor --metering**, correct the affected source if possible, and use **bootstrap <file.jsonl> --rescan**. The bootstrap result reports known issues for the current day under the saved rules. It cannot certify proposed prices or other transcripts.

## Configuration and maintenance in this build

- Preview a candidate with **node cli.cjs limits --from candidate.json**. Add **--apply** to replace the four daily thresholds and the price list as a group. Omitted values in that group are cleared. Other settings remain in place. The console and this import use the same editor. Direct JSON edits become tracked once a hook reads a valid file. To turn off rules intentionally, save an empty object. Removing the file can stop delegation.
- A pending journal and the SQLite policy_commit record support recovery. A successful commit retains the prior and current policy in the private ledger. A conflicting outside edit blocks recovery. A missing state directory cannot be detected locally. Protect the entire folder and snapshots.
- Strict metering can pause delegation while the client catches up. Run bootstrap on large transcripts before relying on these checks. Explicit **meteringErrorPolicy** value **warn** allows known gaps and backlog with incomplete counts. Other errors may still block. The Stop sampler depends on client support and completion. The console uses a background worker, a normalized cache and cooperative cancellation.
- **gc 90 --backups --dry-run** previews normal GC plus settings backups older than 90 days, including the earliest one. Review before using **--apply**. That can remove your original rollback point. Backups may include credentials. On Windows check inherited folder ACLs.
- On a trusted local disk, opt in with **BRAKE_JOURNAL=WAL** or revert with **DELETE** on a writable connection while other clients are stopped. This mode persists. Preserve sidecar files when backing up. WAL still permits only one writer. **BRAKE_BUSY_MS** accepts 100–5000 ms per lock wait, default 1500. Pause hooks before repair or heavy cleanup.
