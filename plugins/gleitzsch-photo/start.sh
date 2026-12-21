#!/bin/sh
set -eu
cd "$(/usr/bin/dirname "$0")"
for runtime in /Applications/ChatGPT.app/Contents/Resources/node \
    "${HOME:-}/Applications/ChatGPT.app/Contents/Resources/node" \
    /opt/homebrew/bin/node /usr/local/bin/node "$(command -v node || true)"; do
    case "$runtime" in
        /*) ;;
        *) continue ;;
    esac
    if [ -x "$runtime" ] && "$runtime" -e \
        'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' </dev/null >/dev/null 2>&1; then
        exec "$runtime" ./server.mjs
    fi
done
echo 'Gleitzsch Photo requires Node.js 22 or later on this Mac.' >&2
exit 1
