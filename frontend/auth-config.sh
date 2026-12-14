#!/bin/sh
set -eu
url="${BANK_PUBLIC_IDENTITY_URL:-http://localhost:8191}"
case "$url" in
  http://localhost:*|http://127.0.0.1:*)
    port="${url##*:}"
    case "$port" in ''|*[!0-9]*) echo "Invalid loopback identity port." >&2; exit 1 ;; esac
    [ "${#port}" -le 5 ] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || {
      echo "Invalid loopback identity port." >&2; exit 1;
    }
    # Reconstructing the pattern also rules out extra paths or credentials.
    case "$url" in
      "http://localhost:$port"|"http://127.0.0.1:$port") ;;
      *) echo "Invalid loopback identity URL." >&2; exit 1 ;;
    esac
    ;;
  https://*)
    printf '%s\n' "$url" | grep -Eq '^https://[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?(:[0-9]{1,5})?$' || {
      echo "BANK_PUBLIC_IDENTITY_URL must be an exact HTTPS origin." >&2; exit 1;
    }
    ;;
  *)
    echo "BANK_PUBLIC_IDENTITY_URL must use HTTPS or loopback HTTP." >&2; exit 1
    ;;
esac
printf '{"url":"%s","realm":"banking-lab"}\n' "$url" > /tmp/bank-auth-config.json
