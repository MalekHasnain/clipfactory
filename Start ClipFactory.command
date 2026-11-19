#!/bin/zsh
# ClipFactory starter — double-click this file to run ClipFactory.
cd "$(dirname "$0")"
if lsof -i :4788 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "ClipFactory is already running."
else
  node server.mjs &
fi
sleep 1
open http://localhost:4788
