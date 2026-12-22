#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../backend"
node dist/scripts/betaSnapshot.js publish
node dist/scripts/betaSnapshot.js status
