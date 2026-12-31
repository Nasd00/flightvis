#!/usr/bin/env python3
"""
Create the parity-programme labels, milestones and issues on GitHub.

Idempotent: re-running updates existing items in place rather than creating
duplicates, so it is safe to edit `issues.py` and run again.

    python3 scripts/bootstrap_issues.py --dry-run   # show what would happen
    python3 scripts/bootstrap_issues.py             # apply

Requires `gh` to be authenticated (`gh auth login`).

Dependencies between issues are written as `FV-xx` in the definitions and
rewritten to real `#123` links in a second pass, once every issue has a number.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

from issues import ISSUES, LABELS, MILESTONES, PREAMBLE, HANDOFF, UI_PASS, REPO


class GhError(RuntimeError):
    pass


def gh(*args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["gh", *args], capture_output=True, text=True,
    )
    if check and result.returncode != 0:
        raise GhError(f"gh {' '.join(args)}\n{result.stderr.strip()}")
    return result.stdout.strip()


def api(path: str, *args: str, method: str = "GET") -> str:
    return gh("api", "-X", method, f"repos/{REPO}/{path}", *args)


def preflight() -> None:
    try:
        gh("auth", "status")
    except GhError:
        sys.exit("Not authenticated. Run:  gh auth login")
    try:
        gh("repo", "view", REPO, "--json", "name")
    except GhError:
        sys.exit(f"Cannot reach {REPO}. Check the name and your permissions.")


# ---------------------------------------------------------------- labels --

def sync_labels(dry: bool) -> None:
    # A dry run must not need credentials, so skip the read too.
    existing: set[str] = set()
    if not dry:
        existing = {l["name"] for l in json.loads(
            gh("label", "list", "-R", REPO, "--limit", "200", "--json", "name")
        )}
    for name, colour, desc in LABELS:
        verb = "update" if name in existing else "create"
        if dry:
            print(f"  [{verb}] label {name}")
            continue
        action = ["label", "edit" if name in existing else "create", name,
                  "-R", REPO, "--color", colour, "--description", desc]
        gh(*action)
        print(f"  {verb}d label {name}")


# ------------------------------------------------------------ milestones --

def sync_milestones(dry: bool) -> dict[str, int]:
    existing: dict[str, int] = {}
    if not dry:
        raw = api("milestones?state=all&per_page=100")
        existing = {m["title"]: m["number"] for m in json.loads(raw)} if raw else {}
    numbers: dict[str, int] = {}

    for title, desc in MILESTONES:
        if title in existing:
            numbers[title] = existing[title]
            if not dry:
                api(f"milestones/{existing[title]}", "-f", f"description={desc}",
                    method="PATCH")
            print(f"  {'[update]' if dry else 'updated'} milestone {title}")
            continue
        if dry:
            print(f"  [create] milestone {title}")
            numbers[title] = -1
            continue
        created = json.loads(api("milestones", "-f", f"title={title}",
                                 "-f", f"description={desc}", method="POST"))
        numbers[title] = created["number"]
        print(f"  created milestone {title}")
    return numbers


# ---------------------------------------------------------------- issues --

def compose(spec: dict) -> str:
    """Assemble the full issue body from its parts."""
    parts = [PREAMBLE, spec["body"]]
    if spec["blocked_by"]:
        parts.append("\n**Blocked by** — " + ", ".join(spec["blocked_by"]))
    parts.append(HANDOFF)
    if spec["ui_pass"]:
        parts.append(UI_PASS)
    return "\n".join(parts)


def find_existing() -> dict[str, int]:
    """Map FV-id -> issue number for issues already on the board."""
    raw = gh("issue", "list", "-R", REPO, "--state", "all", "--limit", "300",
             "--json", "number,title")
    found: dict[str, int] = {}
    for item in json.loads(raw):
        match = re.match(r"(FV-\d+)", item["title"])
        if match:
            found[match.group(1)] = item["number"]
    return found


def sync_issues(milestones: dict[str, int], dry: bool) -> dict[str, int]:
    existing = {} if dry else find_existing()
    numbers: dict[str, int] = {}

    for spec in ISSUES:
        fv = spec["fv"]
        body = compose(spec)

        if fv in existing:
            numbers[fv] = existing[fv]
            if not dry:
                gh("issue", "edit", str(existing[fv]), "-R", REPO,
                   "--title", spec["title"], "--body", body,
                   "--milestone", spec["milestone"])
            print(f"  {'[update]' if dry else 'updated'} #{existing[fv]} {fv}")
            continue

        if dry:
            print(f"  [create] {fv} · {spec['milestone']} · {', '.join(spec['labels'])}")
            continue

        args = ["issue", "create", "-R", REPO,
                "--title", spec["title"], "--body", body,
                "--milestone", spec["milestone"]]
        for label in spec["labels"]:
            args += ["--label", label]
        url = gh(*args)
        numbers[fv] = int(url.rstrip("/").split("/")[-1])
        print(f"  created #{numbers[fv]} {fv}")

    return numbers


def link_dependencies(numbers: dict[str, int], dry: bool) -> None:
    """Second pass: rewrite FV-xx dependency references as real #N links."""
    for spec in ISSUES:
        if not spec["blocked_by"] or spec["fv"] not in numbers:
            continue
        body = compose(spec)
        for dep in spec["blocked_by"]:
            if dep in numbers:
                body = body.replace(
                    f"**Blocked by** — ",
                    f"**Blocked by** — ", 1
                ).replace(dep, f"{dep} (#{numbers[dep]})")
        if dry:
            print(f"  [link] {spec['fv']} -> {spec['blocked_by']}")
            continue
        gh("issue", "edit", str(numbers[spec["fv"]]), "-R", REPO, "--body", body)
        print(f"  linked #{numbers[spec['fv']]} {spec['fv']}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true",
                        help="print the plan without touching GitHub")
    args = parser.parse_args()

    if not args.dry_run:
        preflight()

    print(f"\nRepository: {REPO}{'  (DRY RUN)' if args.dry_run else ''}\n")
    print("Labels")
    sync_labels(args.dry_run)
    print("\nMilestones")
    milestones = sync_milestones(args.dry_run)
    print("\nIssues")
    numbers = sync_issues(milestones, args.dry_run)
    if numbers:
        print("\nDependency links")
        link_dependencies(numbers, args.dry_run)

    print(f"\nDone. {len(ISSUES)} issues across {len(MILESTONES)} milestones.")
    if args.dry_run:
        print("Nothing was written. Re-run without --dry-run to apply.")


if __name__ == "__main__":
    main()
