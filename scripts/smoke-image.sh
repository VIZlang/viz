#!/usr/bin/env bash
# Smoke-test a viz image: it must answer the expected version and prove the README's payment service.
#   scripts/smoke-image.sh IMAGE VERSION [PLATFORM]
# IMAGE may be a tag or a digest reference; PLATFORM is passed to `docker run --platform` (for example linux/arm64).
set -euo pipefail
image=$1
want=$2
platform=${3:+--platform=$3}

got=$(docker run --rm $platform "$image" --version)
if [ "$got" != "$want" ]; then
  echo "$image${3:+ ($3)} says $got, not $want"
  exit 1
fi

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
chmod 755 "$dir"
cat > "$dir/service.viz" <<'VIZ'
type Amount = int[1..500]
contract Payment {
  message Authorize(amount: Amount)
  message Authorized
  message Declined
  protocol {
    initial Idle
    Idle    ? Authorize  -> Pending
    Pending ! Authorized -> Idle
    Pending ! Declined   -> Idle
  }
}
contract Acquirer {
  message Request(amount: Amount)
  message Approved
  message Rejected
  protocol {
    initial Ready
    Ready ? Request  -> Busy
    Busy  ! Approved -> Ready
    Busy  ! Rejected -> Ready
  }
}
service Payments {
  provides cli: Payment
  requires acq: Acquirer
  property approved_first: acq?Approved precedes each cli!Authorized
  property same_amount:    cli?Authorize(a) precedes each acq!Request(a)
  goal authorize: reach cli!Authorized
  goal decline:   reach cli!Declined
  faults { loss 1, dup 1 }
}
VIZ
cat > "$dir/component.viz" <<'VIZ'
component PaymentImpl for Payments {
  on cli?Authorize(amount) { send acq!Request(amount) }
  on acq?Approved          { send cli!Authorized }
  on acq?Rejected          { send cli!Declined }
}
VIZ
chmod 644 "$dir"/*.viz
out=$(docker run --rm $platform -v "$dir:/work:ro" "$image" check service.viz component.viz)
result=$(printf '%s' "$out" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result))')
if [ "$result" != "proved" ]; then
  echo "$image${3:+ ($3)}: expected proved, got $result"
  printf '%s\n' "$out"
  exit 1
fi
echo "$image${3:+ ($3)}: $got, proved"
