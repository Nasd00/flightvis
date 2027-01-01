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
#   scripts/cleanup-agents.sh --worktrees          # dry run: finished agent worktrees
#   scripts/cleanup-agents.sh --worktrees --remove # remove them and their local branches
#
# Agent worktrees live in one folder, $WT_ROOT (../flightvis-worktrees/fv-*).
# A worktree is "finished" when its branch's PR is merged or closed and it has
# no uncommitted changes to tracked files. Legacy locations (../fv-*,
# .claude/worktrees/*) are swept too. Needs `gh`; without it, nothing is removed.
set -u
MODE="${1:-}"
STALE_SECS=$((180 * 60))
MAIN="$(cd "$(dirname "$0")/.." && pwd)"
WT_ROOT="$(dirname "$MAIN")/flightvis-worktrees"

if [ "$MODE" = "--worktrees" ]; then
  REMOVE="${2:-}"
  command -v gh >/dev/null || { echo "gh not found; skipping"; exit 0; }
  prs="$(cd "$MAIN" && gh pr list --state all --limit 500 --json headRefName,state --jq '.[]|"\(.headRefName) \(.state)"' 2>/dev/null)" || { echo "gh failed; skipping"; exit 0; }
  n=0
  while read -r wt br; do
    case "$wt" in "$WT_ROOT"/*|"$(dirname "$MAIN")"/fv-*|"$MAIN"/.claude/worktrees/*) ;; *) continue;; esac
    br="${br#refs/heads/}"
    state="$(printf '%s\n' "$prs" | awk -v b="$br" '$1==b{print $2}' | sort -u | tr '\n' ' ')"
    case "$state" in *OPEN*|"") continue;; esac           # open PR, or never opened: in use
    [ -n "$(git -C "$wt" status --porcelain --untracked-files=no 2>/dev/null)" ] && { echo "keep (uncommitted): $wt"; continue; }
    echo "finished ($state): $wt [$br]"; n=$((n+1))
    if [ "$REMOVE" = "--remove" ]; then
      git -C "$MAIN" worktree remove --force "$wt" && git -C "$MAIN" branch -D -q "$br" 2>/dev/null
    fi
  done < <(git -C "$MAIN" worktree list --porcelain | awk '/^worktree /{w=substr($0,10)} /^branch /{print w" "$2}')
  git -C "$MAIN" worktree prune
  [ "$REMOVE" = "--remove" ] && echo "removed $n" || echo "$n finished (dry run; add --remove)"
  exit 0
fi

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
    "$WT_ROOT"/*|"$(dirname "$MAIN")"/fv-*|"$MAIN"/.claude/worktrees/*|/private/tmp/claude-*|/tmp/claude-*) candidates+=("$pid");;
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
