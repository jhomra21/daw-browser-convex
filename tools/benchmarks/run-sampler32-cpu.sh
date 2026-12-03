#!/bin/sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
build_dir=${SAMPLER32_BUILD_DIR:-/tmp/sampler32-cpu-benchmark}

cmake -S "$repo_root/tools/benchmarks" -B "$build_dir" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_CXX_FLAGS_RELEASE="-O3 -DNDEBUG"
cmake --build "$build_dir" --target sampler32-cpu --parallel
"$build_dir/sampler32-cpu" "$@"
