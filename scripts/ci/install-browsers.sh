#!/usr/bin/env bash
# Playwright's browsers and the system packages they need, for a CI job: install-browsers.sh chromium [firefox webkit]
#
# The packages come from the runner's Ubuntu mirror, which is sometimes slow enough (tens of seconds a package) that
# the install runs into the job's time limit and the job is cancelled. Each attempt has its own limit; after one that
# runs out or fails, the stuck apt is stopped, dpkg finishes what it unpacked, and the next attempt uses Ubuntu's
# own archive instead of the runner's mirror.
set -uo pipefail

ATTEMPT_SECONDS="${INSTALL_BROWSERS_SECONDS:-600}"

attempt() {
  # timeout signals the whole process group it starts, so apt and dpkg under npx stop with it.
  timeout --kill-after=20 "$ATTEMPT_SECONDS" npx playwright install --with-deps "$@"
}

if attempt "$@"; then exit 0; fi
echo "::warning::Browser install timed out or failed; trying again from archive.ubuntu.com"
sudo pkill -x apt-get || true
sudo pkill -x dpkg || true
sleep 2
sudo dpkg --configure -a || true
# GitHub's runners name their mirror in apt-mirrors.txt (a "mirror+file:" source), others in the source files.
for f in /etc/apt/apt-mirrors.txt /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources; do
  [ -f "$f" ] || continue
  sudo sed -i -E -e 's#mirror\+file:/etc/apt/apt-mirrors\.txt#http://archive.ubuntu.com/ubuntu/#g' \
    -e 's#https?://[a-z0-9.-]*\.archive\.ubuntu\.com/ubuntu#http://archive.ubuntu.com/ubuntu#g' "$f"
done
attempt "$@"
