#!/usr/bin/env bash
name="$(basename "$0")"
echo "$name $(basename "$PWD") $*" >> "$FAKE_LOG"
fail() { [ "$FAKE_FAIL" = "$1" ] && exit 1; exit 0; }
case "$name" in
  npm) [ "$1" = test ] && fail tests; [ "$1" = run ] && fail site-build; exit 0 ;;
  npx) exit 0 ;;
  node) echo "${FAKE_NODE_MAJOR:-22}"; exit 0 ;;
  firebase) fail firebase ;;
  gcloud)
    [ "$1" = builds ] && fail build
    [ "$2" = deploy ] && fail deploy
    case "$*" in
      *spec.template*) echo "${FAKE_SERVED_IMAGE:-$FAKE_IMAGE}" ;;
      *latestReadyRevisionName*) echo "encompax-sil-api-00080-abc" ;;
    esac ;;
  curl)
    case "$*" in
      */api/health*) printf '{"status":"ok","service":"encompax-sil-api","revision":"%s"}' "${FAKE_LIVE_REVISION:-encompax-sil-api-00080-abc}" ;;
    esac ;;
esac
exit 0
