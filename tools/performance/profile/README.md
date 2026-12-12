# Profiling tools (perf-profile-2026-12)

Run order is in `acceptance-reports/perf-profile-2026-12/report.md` (Methodology).

- `profile-web.ts`, `profile-electron.ts`: drive the production web build (headless shell) or packaged Electron app over CDP, load the 30-track fixture, and capture state, memory-infra dumps, heap snapshots, CPU profiles and traces into `/tmp/perf-profile`.
- `profile-runtime.ts`: in-page probe (audio-graph counters, mutation counter).
- `cdp.ts`: minimal CDP client.
- `analyze-heap.ts <snapshot> [n]`: retained size by constructor and ArrayBuffer owner chain.
- `analyze-cpu.ts <cpuprofile>`: self/inclusive time by frame and source file.
- `summarize-sample.ts <sample.txt>`: busy samples per thread from macOS `sample`.
- `bundle-stats.vite.config.ts`: build with per-module rendered sizes in `/tmp/perf-profile/bundle-modules.json`.

Raw heap snapshots, traces and profiles are not committed (80 to 100 MB each).
