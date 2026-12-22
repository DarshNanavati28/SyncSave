#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
if ! command -v tailscale >/dev/null; then
  echo 'Install Tailscale on Linux and Android, sign both into your private network, then run this launcher again.'
  echo 'https://tailscale.com/download'
  exit 1
fi
exec python3 syncsave.py --connect
