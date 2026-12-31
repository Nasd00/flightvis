#!/usr/bin/env bash
# Kill processes that agents leave behind: Vite dev servers in agent worktrees,
# headless (Playwright) Chrome, and node helper servers in session scratchpads.
#
# Never touches the owner's dev server (main checkout, :5173) or the owner's
# normal Chrome (only --headless instances match).
#
#   scripts/cleanup-agents.sh            # dry run: list what would be killed
#   scripts/cleanup-agents.sh --kill     # kill everything matched
#   scripts/cleanup-agents.sh --stale    # kill only matches older than 3 h
#                                        # (safe while agents are still working)
set -u
MODE="${1:-}"
STALE_SECS=$((180 * 60))
MAIN="$(cd "$(dirname "$0")/.." && pwd)"

etime_secs() {  # ps etime [[dd-]hh:]mm:ss -> seconds
  local e; e="$(ps -o etime= -p "$1" 2>/dev/null | tr -d ' ')"; [ -z "$e" ] && { echo 0; return; }
  local d=0; [[ "$e" == *-* ]] && { d="${e%%-*}"; e="${e#*-}"; }
  IFS=: read -r a b c <<<"$e"
  if [ -z "${c:-}" ]; then echo $((10#$d*86400 + 10#$a*60 + 10#$b)); else echo $((10#$d*86400 + 10#$a*3600 + 10#$b*60 + 10#$c)); fi
}
cwd_of() { lsof -p "$1" -a -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | tail -1; }

candidates=()
# 1. node processes (vite, helper servers) whose cwd is an agent worktree or a scratchpad.
for pid in $(pgrep -x node) $(pgrep -f 'node .*vite') ; do
  cwd="$(cwd_of "$pid")"; [ -z "$cwd" ] && continue
  [ "$cwd" = "$MAIN" ] && continue                       # owner's checkout
  case "$cwd" in
    "$(dirname "$MAIN")"/fv-*|"$MAIN"/.claude/worktrees/*|/private/tmp/claude-*|/tmp/claude-*) candidates+=("$pid");;
  esac
done
# 2. headless Chrome roots (children die with them).
for pid in $(pgrep -f 'Google Chrome.app/Contents/MacOS/Google Chrome .*--headless'); do candidates+=("$pid"); done

seen=" "; n=0
for pid in "${candidates[@]:-}"; do
  [ -z "$pid" ] && continue; [[ "$seen" == *" $pid "* ]] && continue; seen+="$pid "
  age="$(etime_secs "$pid")"
  [ "$MODE" = "--stale" ] && [ "$age" -lt "$STALE_SECS" ] && continue
  printf '%-7s %6ss  %s\n' "$pid" "$age" "$(ps -o command= -p "$pid" | cut -c1-110)"
  n=$((n+1))
  [ "$MODE" = "--kill" ] || [ "$MODE" = "--stale" ] && kill "$pid" 2>/dev/null
done
case "$MODE" in --kill|--stale) echo "killed $n";; *) echo "$n matched (dry run; pass --kill or --stale)";; esac
