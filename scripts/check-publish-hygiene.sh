#!/usr/bin/env bash
# check-publish-hygiene.sh: no VERSIONED file carries an address of a host of ours or a workstation
# path (looprag#182).
#
# WHY. This repo already has LICENSE, NOTICE, SECURITY.md and CODE_OF_CONDUCT: it is being prepared for
# publication. And published history is public RETROACTIVELY: unlike almost every technical
# debt, this one cannot be undone. The gate runs over `git ls-files` (what will be published), not over the
# working directory, which holds things ignored on purpose.
#
# ## What it does NOT flag, and why that is the design and not a gap
#
# The first version of this script flagged 20 files, almost all LEGITIMATE FIXTURES: `169.254.169.254`
# in the SSRF tests (precisely the metadata address the guard exists to block),
# `93.184.216.34` (example.com) in the DNS tests, `/home/dev/looprag` in a synthetic path test.
# A gate that fails the security test for containing the address it tests gets turned off in the first
# week, and takes with it the protection it should give.
#
# So the criterion is narrow on purpose:
#   - IP: only GLOBALLY ROUTABLE. Every private/reserved/link-local/CGNAT/multicast/
#     documentation address is, by construction, a test constant: it cannot be a host of ours.
#   - Path: only the home of a REAL user. `/home/{runner,node,dev,...}` are CI or synthetic.
#
# False negative accepted and DECLARED: a host of ours on an IP in a documentation range would pass.
# There is none, and the alternative (flag everything) has already proven to cost more than it protects.
set -uo pipefail

# Synthetic/CI homes: never anyone's workstation.
SYNTHETIC_HOME='/(home|Users)/(runner|node|dev|user|ubuntu|app|vscode|test)/'
# example.com: the canonical documentation IP used in the DNS tests.
DOC_IP='93\.184\.216\.34'
# Ranges that are NOT globally routable (private, reserved, link-local, CGNAT, multicast,
# documentation) plus the public resolvers used as constants in tests.
NON_ROUTABLE='(^|[^0-9.])(10\.|127\.|169\.254\.|192\.168\.|192\.0\.0\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.|0\.|22[4-9]\.|23[0-9]\.|24[0-9]\.|25[0-5]\.|198\.1[89]\.|1\.1\.1\.1|8\.8\.8\.8|255\.255)'

# A version of a Python package can have four numbers: `name==5.1.0.95` in a list of requirements, and in
# `uv.lock` a line with the version or with a file of PyPI. None of them is an address.
PINNED_VERSION='^[0-9]+:([A-Za-z0-9._-]+==([0-9]+\.){3}[0-9]+$|version = "([0-9]+\.){3}[0-9]+"$|.*url = "https://files\.pythonhosted\.org/packages/[0-9a-f/]+/[A-Za-z0-9_]+-([0-9]+\.){3}[0-9]+[-.])'

bad=0
report() {
  if [ "${bad}" -eq 0 ]; then
    echo "publish-hygiene: VERSIONED files with a host address or workstation path:" >&2
  fi
  bad=1
  printf '  %s: %s\n' "$1" "$2" >&2
}

while IFS= read -r -d '' file; do
  while IFS= read -r line; do
    printf '%s' "${line}" | grep -qE "${NON_ROUTABLE}" && continue
    printf '%s' "${line}" | grep -qE "${DOC_IP}" && continue
    printf '%s' "${line}" | grep -qE "${PINNED_VERSION}" && continue
    report "${file}" "${line}"
  done < <(grep -nEI '([0-9]{1,3}\.){3}[0-9]{1,3}' "${file}" 2>/dev/null || true)

  while IFS= read -r line; do
    printf '%s' "${line}" | grep -qE "${SYNTHETIC_HOME}" && continue
    report "${file}" "${line}"
  done < <(grep -nEI '/(home|Users)/[a-z][a-z0-9_-]*/' "${file}" 2>/dev/null || true)
done < <(git ls-files -z)

if [ "${bad}" -ne 0 ]; then
  cat >&2 <<'MSG'

Fix before publishing: move the operation out of the repo (runbook, Step 7), replace the absolute
path with `~` or `<workspace>`, or stop versioning the artifact.
MSG
  exit 1
fi
echo "publish-hygiene: no versioned file carries an address of a host of ours or a workstation path."
