# Performance measurement contract

How the performance rewrite (docs/plans/perf-rewrite.md section 1) is measured, and how a change is held to the targets.
Everything here is a harness: the product only gains four inert `performance.mark` calls (`src/lib/perf-marks.ts`) and one
main-process log stamp (`session-committed`, `apps/desktop/benchmark-startup-stage.ts`). Both do nothing unless a harness enables them.

## What is measured

| Metric | Definition |
| --- | --- |
| **Open to ready** (primary) | From the `daw:project-open-start` mark (the click on the project row in the dashboard) to the audio being ready to play. Web: the `daw:ready-to-play` mark at the end of the portable session commit. Mac: the first native `commitTransaction` after the open, stamped by the main process (`[benchmark-startup] session-committed epochMs=...`) on the same wall clock as the renderer mark. |
| Page load to editor interactive (secondary) | Navigation start of a fresh load of the opened project to the `daw:editor-interactive` mark (the timeline ruler's first settled render). |
| Memory | macOS `footprint` (phys_footprint) summed over every process of the app or browser tree, and per process type. Median of 6 samples taken 5 s apart, starting 30 s into playback. Idle (project open, not playing) is reported too. |
| CPU | Process CPU-time delta of the whole tree over a 60 s window that starts 30 s into playback, as percent of one core, per process type. The primary web number is renderer + GPU process. |
| JS heap | `Runtime.getHeapUsage` after two forced GCs, in a separate launch. |
| Native gates (Mac) | Delta over the playing window of `deadlineMisses`, `rejectedBlocks` and the audio worklet fault count from `host diagnostics-v2`. All must be 0. |
| Clock drift (web) | Audio clock against wall clock over the window; must stay at most 70 ms. |

Opening a project needs a Play press in a browser (the audio context cannot start without one), so the harness arms a
page-side observer that presses Play the moment the opened project is complete (31 or 33 tracks and clips present). No
harness polling is inside the timed interval, but the interval does include that first Play preparation. The Mac interval
ends at the first native session commit after the open; the same commit path is used by the first Play.

No DevTools session is attached while memory or CPU is measured: the harness sets up with CDP, presses Play, detaches,
waits 30 s, and measures from outside with `ps` and `footprint`. Timing runs and the heap run keep CDP attached, in separate launches.

Each set is N runs (default 5). A set is **valid** only if (max - min) <= 15% of the median for every primary metric.
A machine with a 1-minute load average above 1.0 is refused (the run waits up to 10 minutes for it to settle, then fails);
the load average is stored with every run. `PERF_SMOKE=1` skips that refusal for debugging the harness only; such output is
marked `smoke` and the gate rejects it.

## Fixtures

* `30-track-v2`: the 31-track audio project (`bun run perf:30-track:fixture`). It is **not byte-reproducible** (random asset ids), so the sha256 of the archive each set used is stored in its summary.
* `30-track-devices-v1`: 33 tracks with Compressor and EQ on 8 tracks, Reverb and Delay on 4 each, and Synth, Drum Rack and Sampler instrument tracks. Byte-reproducible; `bun run perf:devices:fixture` verifies `tools/performance/fixtures/30-track-devices-v1.dawproject.sha256`. The Mac run additionally adds ValhallaSupermassive through the Effects browser (it must be installed in `/Library/Audio/Plug-Ins/VST3`); the web run skips the VST3.

## Commands

Machine: quiet (`uptime` 1-minute load average <= 1.0), no other builds, tests, simulators or agent sessions running.
Helium is the browser for the web run (`PERF_BROWSER` overrides it); it is launched headed with a private profile, so the user's own browser is untouched.

```sh
bun install
AGENT_BROWSER_EXECUTABLE_PATH=/Applications/Helium.app/Contents/MacOS/Helium bun run perf:30-track:fixture
AGENT_BROWSER_EXECUTABLE_PATH=/Applications/Helium.app/Contents/MacOS/Helium bun run perf:devices:fixture
bun run build
(cd packages/control-cli && bun run build)
(cd apps/desktop && VST3_SDK_PATH=<vst3sdk> bun run package)

OUT=$PWD/acceptance-reports/perf-contract/<name>
bun run perf:measure:web -- --out $OUT --skip-build
bun run perf:measure:mac -- --out $OUT
bun run perf:gate -- --before <stored before dir> --after $OUT
```

`--fixture 30-track|devices|both` and `--runs N` narrow a run. Each run writes `<target>-<fixture>/<kind>-<n>.json`; each target writes `summary-<target>.json`.
`perf:gate` passes only if every primary metric of every target and fixture is at most 50% of the stored before median, the after sets are valid, and there are no native deadline misses, rejected blocks or worklet faults, and web clock drift stays within 70 ms.
