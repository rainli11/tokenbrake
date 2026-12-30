# TokenBrake

Replay Claude Code sessions locally. See which tasks delegated repeatedly, then set a cumulative Agent request limit for each session.

**Experimental · MIT · Node.js 20+ · Zero runtime dependencies**

![Interactive local report using synthetic data](dashboard.png)

## Try it without changing settings

Download the source and run these commands from the extracted directory.

~~~sh
node cli.cjs scan --demo
node cli.cjs demo
~~~

Open the HTML filename printed by the command. An existing preview.html is preserved. Move the slider from 2 to 3. In the five synthetic sessions, requests over the limit fall from seven to four. The slider only simulates the policy.

## Audit your own sessions

~~~sh
node cli.cjs scan
node cli.cjs scan "/path/to/project-logs" 14
node cli.cjs replay sample.jsonl 2
~~~

Scan defaults to the last 30 rolling days under ~/.claude/projects. Open the timestamped HTML in your current directory. Replay counts requests in one JSONL file without a time filter. Scan requires timestamped assistant messages with session and message IDs. It uses the highest observed value of each cumulative usage counter per message ID within a session and deduplicates tool IDs. Missing or partial logs affect totals. Cache reads and writes have different prices. No dollar savings are inferred. Identical tool names and serialized inputs can indicate routine work.

### Find the sessions worth reviewing

Sort by agent count, total tokens, repeated calls or most recent activity. Turn on **Over cap only** to narrow the table, then export its current rows to CSV. Summary cards always cover the entire scan. The UTC timestamp is the last included assistant message. Both exports contain hashed session IDs. Keep them private.

## Enable the hook in one trusted project

Keep this checkout in a stable, trusted location. From the project you want to protect, run the following with the actual absolute script path.

~~~sh
node /path/to/tokenbrake/cli.cjs install 2
node /path/to/tokenbrake/cli.cjs status
~~~

Installation merges a [PreToolUse hook](https://code.claude.com/docs/en/hooks) into .claude/settings.local.json and reformats JSON. Review changes and restart Claude Code. Check /hooks and make sure node is on the hook shell PATH. Use a disposable session to verify behavior. Run install again to change the limit (1–99).

Agent and legacy Task requests consume slots even if later rejected or unsuccessful. Once the cap is reached the hook returns deny. Session counters persist across resumes. To add slots use the session key from status. Remove the hook before moving or deleting the checkout.

~~~sh
node /path/to/tokenbrake/cli.cjs grant 0123456789abcdef 1
node /path/to/tokenbrake/cli.cjs uninstall
~~~

Restart Claude Code after uninstalling. Local counters remain under ~/.tokenbrake/sessions (override with BRAKE_HOME). Status shows used slots, extras and unique denied attempts. Concurrent retries of the same request share a slot. State storage must support hard links (for example NTFS, APFS or ext4). If slot creation fails the hook denies delegation. The hook cannot stop running agents, external API calls, Workflow or a single expensive request. Disabled hooks, timeouts and processes with access to local settings can bypass it. Use provider billing controls for financial limits.

## Privacy and testing

No network calls. Reports contain session hashes and usage aggregates. Treat them as private. Never submit transcripts, settings or real reports in public issues. Share synthetic reproductions with OS, Node and Claude Code versions.

Run **python test.py** with Python 3.10+ and Node on PATH. Tests exercise concurrent subprocesses, configuration round trips, generated shell commands and synthetic logs. Live Claude Code integration still needs validation. Contributions with small test fixtures are welcome.

## AI disclosure

OpenAI Codex generated the initial implementation, documentation and tests. This alpha has been tested with synthetic data on Windows. Independent review and reports from real Claude Code sessions are welcome. Please keep private logs out of public issues.
