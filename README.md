# TokenBrake

Limit **Agent and Task requests per Claude Code session**. Explore historical delegation and repeated operations in a local report. Optionally share daily caps across sessions and block subsequent delegations when observed token usage reaches a threshold. A single request can still exhaust a budget. An agent with your shell permissions can remove its own hook, edit limits or erase state. Use provider billing controls for financial limits.

Experimental · Node 20+ · MIT · Zero runtime dependencies · No network calls

![Synthetic session drill-down](dashboard.png)

## First look

Download or clone this repository. From its root run:

~~~sh
node cli.cjs scan --demo
node cli.cjs demo
~~~

Open the HTML filename printed by scan. Expand the first session and inspect repeated input fingerprints. Change the cap from 2 to 3 to reduce simulated excess from 7 to 4 requests across five synthetic sessions. No settings change during simulation.

## Audit

~~~sh
node cli.cjs scan
node cli.cjs scan --desktop --all
node cli.cjs scan "/path/to/project-logs" 14 --cap 3 --cache
node cli.cjs replay sample.jsonl 2 --all
node cli.cjs scan sample.jsonl --all
~~~

Both modes use the same audit engine. Default window is 30 rolling days ending now. Use --days N for a custom window or --all to include historical, future and undated records (including sample.jsonl). The demo ignores dates. Replay prints totals. Scan also writes an offline HTML report to the current directory. Exported CSV follows the current filter and sort order. Cards summarize all sessions.

- Default source is ~/.claude/projects or CLAUDE_CONFIG_DIR/projects. On Windows, --desktop looks for nested .claude/projects under Claude and Claude-3p local-agent-mode-sessions. Layouts vary. Reading desktop logs does not establish support for hooks in that client.
- Project is a hash of the first observed cwd. Use --names to include its basename in HTML. Session IDs are hashed. UTC bounds refer to included assistant records. The details list up to ten repeated input patterns by tool, short fingerprint and count. Unknown tools display as Other. Inputs with equal JSON values after sorting object keys recursively may reflect intentional work.
- Failed files can yield partial results. A failed count produces nonzero exit status. Links are skipped unless --follow-symlinks is specified. Only follow links in trusted directories.
- Optional --cache reuses normalized files by absolute path, byte size and modification time. Changed files are reprocessed. Versioned cache checksums trigger a source reread on corruption. Console diagnostics may include file paths and the first 20 skipped line numbers. A file replaced with identical metadata may yield stale results. Omit --cache to bypass or remove cache-v2 under the state directory. --names disables caching. Temporary disk partitions bound in-memory deduplication for typical large sessions. Disk space and memory still depend on data size and session count.

### How counts work

| Field | Meaning |
| --- | --- |
| Agent calls | Distinct Agent or Task tool IDs in assistant messages per session |
| Messages | Distinct message IDs per session. A missing message ID allows tool counting but contributes no usage |
| Simulated over | Requests above the chosen per-session cap within the scan window |
| Repeats | Calls beyond the first with identical tool name and serialized input in a session, split by delegation vs other tools |
| Tokens | Sum of input, output, cache read and cache creation. Each counter uses its highest observed value per message ID |
| used / extra | Admitted slots and manual grants retained across session resumes |
| denialBuckets / legacyDenied | Occupied buckets (collisions possible) and legacy denial markers, shown separately |

Historical requests may be denied, fail later or never reach the hook. Admission consumes a slot even if downstream permissions reject the action. Simulation excludes grants, previous activity outside the window and actual decisions. None of these metrics counts successful completions. Usage assumes cumulative snapshots. Missing usage can appear as zero. Incremental deltas, corrections and incomplete transcripts can make totals inaccurate. Synthetic tests cover increasing counters. The small desktop sample checked locally had no repeated message IDs, so real streaming behavior remains unverified.

## Project hook

Keep the source in a stable trusted directory. Use the absolute CLI path. Install targets the nearest Git root, or an explicit existing --project path. Upgrade older installs by rerunning install. Inspect manually edited or unmarked old hooks yourself.

~~~sh
node /path/to/tokenbrake/cli.cjs install 2 --project . --dry-run
node /path/to/tokenbrake/cli.cjs install 2 --project .
node /path/to/tokenbrake/cli.cjs doctor --project .
node /path/to/tokenbrake/cli.cjs status
node /path/to/tokenbrake/cli.cjs grant 0123456789abcdef 1
node /path/to/tokenbrake/cli.cjs uninstall --project .
~~~

Config prints the same marked handler for manual merging: node cli.cjs config 2. Install and uninstall edit .claude/settings.local.json, preserving other handlers in strict JSON. Dry-run prints a summary without exposing unrelated settings. Existing files are backed up privately before replacement. Backups contain the entire previous configuration and may contain secrets. Run these commands from the project with the absolute CLI path. Restore requires a selection and only restores the managed cap or removes the handler. It preserves current unrelated settings and uses the current runtime path. The earliest available backup may postdate first installation on upgraded systems. A missing original file is represented by empty settings. Backups persist until manually removed.

~~~sh
node /path/to/tokenbrake/cli.cjs backups --project .
node /path/to/tokenbrake/cli.cjs restore --original --project . --dry-run
node /path/to/tokenbrake/cli.cjs restore --id BACKUP_FILENAME --project .
~~~

Restart Claude Code and verify /hooks after edits. Doctor checks the local handler and simulates blocking and passthrough in a temporary state directory. It cannot verify live execution, global policy, permissions, timeouts or the client shell. The generated command uses absolute paths and a shell fallback to exit 2 on command failure. Requires a compatible shell (POSIX shell or cmd). Only install under the exact Agent/Task matcher. Malformed input to this matched handler denies delegation. Unmatched direct hook calls with unknown input pass through. Read and other identified tools pass through even with invalid caps. Missing or disabled hooks can fail open. No protection for Workflow, direct API access or running tasks. See [Claude Code hooks](https://code.claude.com/docs/en/hooks).

Limits and grant increments accept 1–99. Grant requires an interactive TTY and typed confirmation. This reduces accidental grants. It cannot authenticate the human. State storage needs hard links and lives in ~/.tokenbrake (override BRAKE_HOME). Version 2 reads legacy slots and grants, rejects unknown versions and adds at most 256 denial buckets per session. No automatic expiration. Preview inactive sessions with clean 90 and remove with clean 90 --apply only when sessions are stopped. Age uses directory modification time. Removal resets the session's limit history. Keep state, reports, cache and backups private.

## Optional limits

Run **node cli.cjs limits** to print the path and active settings. To opt in, copy the keys you want from [limits.example.json](limits.example.json) into ~/.tokenbrake/limits.json (or BRAKE_HOME/limits.json). Use valid JSON and positive integers. Remove a key to disable that rule. Invalid policy files block matched delegations. A new session gets a new session allowance. These additional rules span sessions sharing one local state directory.

| Key | Behavior |
| --- | --- |
| projectDailyCalls | UTC day, nearest settings or Git root from hook cwd, falling back to cwd |
| globalDailyCalls | UTC day across projects with the hook installed |
| burst | Global rolling window with calls and seconds (1–86400 seconds) |
| dailyObservedTokens | Global UTC day, sum of highest observed raw token count per transcript path |

Daily call limits count recorded admissions, including those before a rule was enabled. Session grants cannot override global limits. A repeated admitted session and tool ID within 24 hours records RETRY without spending another slot. After 24 hours an old request can count again toward shared limits.

The optional token check reads the current local JSONL transcript at delegation time. A missing, invalid or unreadable transcript blocks the request when the check is enabled. It sums per-message maxima for input, output and both cache counters equally. This is raw volume, not price. It cannot see unvisited transcripts, unsaved usage or future costs. Missing usage can undercount. Duplicated or forked transcripts can double-count. Long logs increase hook latency. Verify client timeouts before relying on this rule.

## History and troubleshooting

- **node cli.cjs history 7** shows seven days of local Agent/Task decisions. Expand a session in the report to compare recorded tool IDs with transcript requests. The last matching decision in the window wins. Unmatched calls may indicate an inactive hook, missing history or a different window. There is no completion signal.
- **doctor** checks for a changed cap or policy since the last recorded project decision, missing session directories, hard-link failures and incomplete history. These checks rely on surviving local evidence. Clearing all data defeats them.
- UTC daily files under history contain hashed identifiers, decision metadata, timestamps and optional observed counts. They persist separately from clean. Archive older files manually while idle. Removing recent history resets shared accounting. Protect the state directory using user ACLs on Windows. Unix mode bits do not provide equivalent Windows protection.
- Hook decisions serialize through history/active.lock. A timeout blocks delegation. After an interrupted process, verify that no hooks are running before removing an abandoned empty lock directory. A logging failure after commitment preserves that decision and attempts to leave an incomplete marker. Stop hooks and inspect the journal before removing this marker. Session slots and history are separate writes. A crash can leave gaps. Back up state before repair.
- A session needs a filesystem with hard links. Deferred temporary cleanup never reverses an admission. Status reports pending files. Clean skips unknown versions and unexpected files.

## Development

Run npm test for node:test, python test.py (or py test.py on Windows) for subprocess integration, and npm run perf for 300,000 unique calls under a 128 MiB V8 old-space limit. This limit excludes other process memory. CI exercises Node 20, 22 and 24 on Windows, macOS and Linux, including syntax and package smoke checks.

OpenAI Codex generated the implementation, tests and documentation. Live Claude Code enforcement still requires independent validation. Please report issues with synthetic reproductions only. Never upload real transcripts or settings.
