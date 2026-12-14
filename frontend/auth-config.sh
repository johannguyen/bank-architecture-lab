#!/bin/sh
set -eu

port="${LAB_KEYCLOAK_PORT:-8190}"
case "$port" in ''|*[!0-9]*) echo "LAB_KEYCLOAK_PORT must be a TCP port." >&2; exit 1 ;; esac
if [ "${#port}" -gt 5 ] || [ "$port" -lt 1 ] || [ "$port" -gt 65535 ]; then
    echo "LAB_KEYCLOAK_PORT must be between 1 and 65535." >&2
    exit 1
fi

printf '{"url":"http://localhost:%s","realm":"architecture-labs"}\n' "$port" > /tmp/bank-auth-config.json
