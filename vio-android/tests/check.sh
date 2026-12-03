#!/usr/bin/env bash
set -euo pipefail
project="$(cd "$(dirname "$0")/.." && pwd)"
classes="$(mktemp -d)"
trap 'rm -rf "$classes"' EXIT
javac --release 17 -d "$classes" "$project/../vio-shared/src/main/java/com/aicarexpert/vio/Odometry.java" "$project/tests/ReplayTest.java"
java -cp "$classes" com.aicarexpert.vio.ReplayTest
