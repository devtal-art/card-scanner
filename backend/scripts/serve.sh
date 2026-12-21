#!/bin/bash
# Runs the OCR service and the backend together in one container.
# If either stops, the other is stopped too, and the host starts the container again.
cd "$(dirname "$0")/.."
trap 'kill $(jobs -p) 2>/dev/null' TERM INT

# 127.0.0.1 only: the OCR service is never reachable from outside.
(cd python-ocr && exec "${OCR_PYTHON:-python}" -m uvicorn app:app --host 127.0.0.1 --port "${OCR_PORT:-8001}") &
node dist/server.js &

wait -n
status=$?
kill $(jobs -p) 2>/dev/null
wait
exit $status
