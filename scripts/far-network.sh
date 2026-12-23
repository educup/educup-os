#!/bin/bash
# A person far from the server on a poor network, on this machine alone: a network namespace of its own, joined to it by
# a virtual cable that delays, slows and loses packets both ways, with an HTTP/2 proxy to the bench's server at its end.
# Nothing else on the machine is slowed. For ui-bench-far.ts. Linux, with sudo.
#
#   sudo bash scripts/far-network.sh up [round trip, ms: 300] [Mbit/s: 3] [% lost each way: 2]
#   sudo bash scripts/far-network.sh shape <round trip> <Mbit/s> <% lost>     (while it is up; 100 % lost: offline)
#   sudo bash scripts/far-network.sh down
set -euo pipefail
NS=agentes-far
NEAR=far-near
FAR=far-far
HERE=10.177.0.1
THERE=10.177.0.2

shape() {
  local half=$((${1:-300} / 2)) rate=${2:-3} loss=${3:-2}
  local net=(netem delay "${half}ms" rate "${rate}mbit" loss "${loss}%" limit 1000)
  tc qdisc replace dev $NEAR root "${net[@]}"
  ip netns exec $NS tc qdisc replace dev $FAR root "${net[@]}"
}

case "${1:-}" in
  up)
    shift
    ip netns add $NS
    ip link add $NEAR type veth peer name $FAR netns $NS
    ip addr add $HERE/30 dev $NEAR
    ip -n $NS addr add $THERE/30 dev $FAR
    # Packets as they cross a real network: never several glued into one, which would be lost together.
    ip link set $NEAR gso_max_segs 1 up
    ip -n $NS link set $FAR gso_max_segs 1 up
    ip -n $NS link set lo up
    shape "$@"
    ;;
  shape)
    shift
    shape "$@"
    ;;
  down)
    ip netns pids $NS 2>/dev/null | xargs -r kill 2>/dev/null || true
    ip link del $NEAR 2>/dev/null || true
    ip netns del $NS 2>/dev/null || true
    ;;
  *)
    sed -n 's/^# \{0,1\}//p' "$0" | sed 1d
    exit 2
    ;;
esac
