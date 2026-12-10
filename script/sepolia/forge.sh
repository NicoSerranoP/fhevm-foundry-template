#!/usr/bin/env bash
# Runs one of the script/sepolia scripts and broadcasts it. The fork's script/sepolia/forge.sh, for this project.
#
#   script/sepolia/forge.sh <Script.s.sol:Contract> [--sig 'fn(types)' args...]
#
# Reads .env (DEPLOYER_PRIVATE_KEY, RPC_URL) from the repo root and signs every run with DEPLOYER_PRIVATE_KEY.
# Settings, all overridable:
#   DEPLOYMENT_ID   the Centrifuge deployment       (default: nico2)
#   FORGE_ARGS      extra forge args                (default: --skip-simulation, see below)
#   MAX_FEE_WEI     fee cap                         (default: 2 gwei, see below)
set -euo pipefail

cd "$(dirname "$0")/../.."
set -a
# shellcheck disable=SC1091
. ./.env
set +a

export DEPLOYMENT_ID="${DEPLOYMENT_ID:-nico2}"
rpc="${RPC_URL:?RPC_URL is not set in .env}"

# Some resolvers lose DNS queries and glibc waits 5 s before asking again; forge resolves the RPC host many times a
# run. A 1 s timeout with more attempts keeps that from dominating a step. Applies only to what this script starts.
export RES_OPTIONS="${RES_OPTIONS:-timeout:1 attempts:4 single-request-reopen}"

sender="$(cast wallet address --private-key "$DEPLOYER_PRIVATE_KEY")"

# Sepolia prices state creation above what forge's local EVM models, so a gas limit taken from the local
# simulation can run out on chain. --skip-simulation leaves each transaction's gas to the RPC's own estimate.
# Set FORGE_ARGS="" to use the local simulation instead, which is right for a local anvil fork.
read -r -a extra <<< "${FORGE_ARGS---skip-simulation}"

# The RPC resets some requests and forge fails the run on it. Running the script again is only safe when nothing
# was sent, since it would repeat what already landed, so a failed run is retried only while the nonce has not moved.
nonce() {
  for _ in 1 2 3 4 5 6; do
    if n="$(cast nonce "$sender" --rpc-url "$rpc" 2>/dev/null)"; then echo "$n"; return 0; fi
  done
  return 1
}

before="$(nonce)" || before=""

out="$(mktemp)"
trap 'rm -f "$out"' EXIT
for attempt in 1 2 3 4; do
  # Forge fixes the fee cap once, at the start of a run, and a long run can see the base fee rise above it. A cap well
  # above the base fee costs nothing: only base fee plus tip is paid
  if forge script "$1" "${@:2}" --rpc-url "$rpc" --private-key "$DEPLOYER_PRIVATE_KEY" --broadcast --slow \
    --with-gas-price "${MAX_FEE_WEI:-2000000000}" -vv "${extra[@]}" > "$out" 2>&1; then
    cat "$out"
    exit 0
  fi
  if [ -z "$before" ] || [ "$(nonce)" != "$before" ]; then break; fi
  echo "run failed before sending anything, retrying ($attempt)" >&2
  sleep 6
done
cat "$out"
exit 1
