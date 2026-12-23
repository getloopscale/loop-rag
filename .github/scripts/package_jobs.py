#!/usr/bin/env python3
"""Splits the workspace packages into the jobs that lint, typecheck and test them.

  package_jobs.py pull-request <selected.json>   the packages pnpm selected for the change
  package_jobs.py publish                        every package, minus the ones the merged pull
                                                 request already checked on this same tree

Both print `jobs=<matrix>` and `any=true|false` for $GITHUB_OUTPUT; `pull-request` adds
`proof=<artifact name>`. Reasons go to stderr.

The proof is an artifact that pr.yml uploads once every job of the run passed. Its name holds the
hash of the tree the run checked out and the packages it covered, and it expires after three days.
GitHub builds the merge commit of a pull request from its head and the tip of the base, so when
develop did not move in between, the commit merged into develop has that same tree, and the same
checks over the same files would run again.

`publish` accepts the artifact only from a green pull_request run of pr.yml, on the head that was
merged, from a branch of this repository. Anything it cannot read counts as no proof, so every
package runs: a failed API call costs runner minutes and never a check.
"""

import json
import os
import pathlib
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
PR_WORKFLOW = ".github/workflows/pr.yml"
# The slow package: lint 40 s, typecheck 22 s and 103 s of tests after a 20 s build (pr run
# 48848645469), so its static checks and its suite are two jobs. The others share one.
SLOW = "looprag-api"


class Unknown(Exception):
    """Something needed for the answer could not be read."""


def every_package():
    return sorted(json.loads(path.read_text())["name"] for path in ROOT.glob("packages/*/package.json"))


def matrix(names):
    jobs = []
    if SLOW in names:
        jobs.append({"name": f"{SLOW} (static)", "packages": SLOW, "static": True, "tests": False})
        jobs.append({"name": f"{SLOW} (tests)", "packages": SLOW, "static": False, "tests": True})
    others = [name for name in names if name != SLOW]
    if others:
        jobs.append({"name": " + ".join(others), "packages": " ".join(others), "static": True, "tests": True})
    return jobs


def proof_prefix(tree):
    return f"checked-{tree}-"


def selected_packages(path):
    selected = json.loads(pathlib.Path(path).read_text())
    # A change outside packages/ selects the workspace root, and then every package runs.
    if any(os.path.samefile(entry["path"], ROOT) for entry in selected):
        return every_package()
    return sorted(entry["name"] for entry in selected)


def api(env, path):
    request = urllib.request.Request(
        f"{env['GITHUB_API_URL']}/repos/{env['GITHUB_REPOSITORY']}/{path}",
        headers={"Accept": "application/vnd.github+json", "Authorization": f"Bearer {env['GITHUB_TOKEN']}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.load(response)
    except (OSError, ValueError) as err:
        raise Unknown(f"{path}: {err}") from err


def pull_request_runs(env, head):
    """The runs of pr.yml for this head, opened from a branch of this repository."""
    found = api(env, f"actions/runs?event=pull_request&head_sha={head}&per_page=100")["workflow_runs"]
    return [
        run
        for run in found
        if run["path"].split("@")[0] == PR_WORKFLOW
        and run["event"] == "pull_request"
        and run["head_sha"] == head
        and (run.get("head_repository") or {}).get("full_name") == env["GITHUB_REPOSITORY"]
    ]


def proven_packages(env):
    if env["GITHUB_EVENT_NAME"] != "push" or env["GITHUB_REF"] != "refs/heads/develop":
        return set(), "only a push to develop can reuse the checks of a pull request"
    commit = api(env, f"git/commits/{env['GITHUB_SHA']}")
    if len(commit["parents"]) != 2:
        return set(), "not the merge commit of a pull request"
    head = commit["parents"][1]["sha"]
    prefix = proof_prefix(commit["tree"]["sha"])

    # The proof is the last job of its run, so a merge right after `PR gate` can find it running.
    attempts = int(env.get("PROOF_ATTEMPTS", "4"))
    runs = pull_request_runs(env, head)
    for _ in range(attempts - 1):
        if all(run["status"] == "completed" for run in runs):
            break
        time.sleep(10)
        runs = pull_request_runs(env, head)

    for run in runs:
        if run["status"] != "completed" or run["conclusion"] != "success":
            continue
        for artifact in api(env, f"actions/runs/{run['id']}/artifacts?per_page=100")["artifacts"]:
            if artifact["name"].startswith(prefix) and artifact["expired"] is False:
                return set(artifact["name"][len(prefix):].split("+")), f"run {run['id']} checked this tree"
    return set(), f"no green pull request run of {head} holds a proof for this tree"


def remaining_packages(env):
    names = every_package()
    try:
        proven, reason = proven_packages(env)
    except (Unknown, KeyError, TypeError, AttributeError) as err:
        proven, reason = set(), f"cannot tell what was checked, so every package runs: {err!r}"
        print(f"::warning::{reason}", file=sys.stderr)
    remaining = [name for name in names if name not in proven]
    print(f"{reason}; to run here: {' '.join(remaining) or 'nothing'}", file=sys.stderr)
    return remaining


def main(argv, env):
    if len(argv) == 3 and argv[1] == "pull-request":
        names = selected_packages(argv[2])
        print(f"proof={proof_prefix(env['TREE'])}{'+'.join(names)}")
    elif len(argv) == 2 and argv[1] == "publish":
        names = remaining_packages(env)
    else:
        print(f"usage: {argv[0]} pull-request <selected.json> | publish", file=sys.stderr)
        return 2
    print("jobs=" + json.dumps(matrix(names)))
    print("any=" + ("true" if names else "false"))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv, os.environ))
