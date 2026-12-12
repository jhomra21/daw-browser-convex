# Performance baseline before the rewrite

Master `28e72a4f9`, 2026-12-11. Apple M3 Pro, 12 CPUs, 18 GB, macOS 27.2. Median of N runs, range in brackets. Source: `tools/performance/baseline/baseline-2026-12-11-28e72a4f9.json`; commands in `tools/performance/baseline/README.md`. Other agent work shared this Mac, so treat the spread as the noise floor.

## Web (production build, headless Chromium, 30-track fixture, 5 runs, 60 s playback)

| Metric | Median | Range |
| --- | --- | --- |
| Landing ready ("New project" shown) | 581 ms | 565 to 582 |
| Cold load to interactive editor | 657 ms | 641 to 670 |
| Main JS chunk, raw / gzip | 3,170,188 B / 893,137 B | single build |
| All JS, raw / gzip (13 files) | 4,122,973 B / 1,163,960 B | single build |
| JS heap used after opening fixture | 61.0 MB | 60.1 to 61.1 |
| JS heap used while playing | 113.7 MB | 96.2 to 117.4 |
| Total browser RSS after opening fixture | 651 MB | 645 to 663 |
| Total browser RSS while playing | 838 MB | 772 to 917 |
| Renderer CPU while playing (incl. AudioWorklet thread) | 41.9% of a core | 36.2 to 43.4 |
| All browser processes CPU while playing | 46.6% of a core | 39.9 to 48.3 |
| Audio clock drift over 60 s | +0.05 s | 0.05 to 0.07 |

The worklet CPU cannot be separated from the renderer on the web. `AudioContext.playoutStats` is unavailable in this browser, so there is no underrun count; the clock stayed within 70 ms of wall time and playback was still running at the end of every run. Frame timing (existing harness, one run): rAF p95 16.7 ms in every phase, 2 long tasks (100 ms total) during playback.

## Desktop Electron (packaged, 30-track fixture, 3 runs, 60 s playback)

| Metric | Median | Range |
| --- | --- | --- |
| App spawn to DevTools ready | 2,082 ms | 2,073 to 2,093 |
| App spawn to interactive editor | 5,070 ms | 5,025 to 5,386 |
| Total RSS of all 5 app processes after opening fixture | 1,355 MB | 1,176 to 1,359 |
| Total RSS while playing | 1,676 MB | 1,474 to 1,761 |
| Renderer RSS while playing | 963 MB | 818 to 997 |
| Native audio host RSS while playing | 299 MB | 277 to 300 |
| Total CPU while playing | 93.6% of a core | 92.9 to 94.7 |
| Renderer CPU | 54.8% | 53.9 to 55.7 |
| Native audio host CPU | 24.4% | 24.4 to 25.0 |
| Main process CPU / GPU CPU | 8.1% / 6.3% | 7.8 to 8.2 / 6.3 to 6.5 |
| Native deadline misses, rejected blocks, worklet faults, inferred stalls | 0 / 0 / 0 / 0 in all 3 runs | |
| Native callback time p50 / max | 2.10 ms / 3.09 ms (512 frames at 48 kHz = 10.7 ms budget) | max 3.07 to 3.69 |

## Dev loop

| Command | Median | Range | Notes |
| --- | --- | --- | --- |
| `bun run typecheck` | 67.7 s | 63.5 to 71.2 | 3 runs, passes |
| `bun run test` (no browser path) | 720.9 s | 719.5 to 729.9 | 3 runs, 7,124 to 7,126 pass, 261 to 263 fail ("Chrome not found" etc.) |
| `bun run test` with Helium | 2,252 s | single run | 7,253 pass, 134 fail |

## Caveats

- `docs/plans/architecture-rewrite.md` does not exist on master; metrics follow the task brief.
- "Time for common commands" is not available: `--command-timings` times harness (`agent-browser`) commands, not product commands.
- The Electron harness was broken on master (renamed package path, a stop check that waits for a playhead span the packaged window lacks). Both are fixed in a separate commit; the baseline was measured with the fix.
- Tests fail on master in this environment, so the test wall time is for a failing suite.
