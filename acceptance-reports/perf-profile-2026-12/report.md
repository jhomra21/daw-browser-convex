# Where memory, CPU and load time go (profile, 2026-12)

Branch `perf-profile`, based on `perf-baseline` (PR #328). No product code changed. Tools are in `tools/performance/profile/`; small raw outputs are in `web/` and `electron/` next to this file. Heap snapshots, traces and `.cpuprofile` files (80 to 100 MB each) stay in `/tmp/perf-profile/` and are not committed.

## Method and caveats (read first)

- Same 30-track fixture as the baseline (`30-track-v2.dawproject`, all 31 clips share one 90 s, 48 kHz stereo source). Web = production build in Playwright `chrome-headless-shell`. Electron = packaged `Crossplat DAW.app`. Own CDP harness, 30 s profile window while playing, one profiling run per target plus 3 Electron startup runs. The machine was shared (12 cores), so treat percentages as ±10%.
- **My absolute numbers differ from the baseline's** because the harness differs. Baseline 5.07 s Electron spawn→interactive contains about 3 s of harness work (agent-browser attach, runtime injection, `waitForBrowserValue`, network-idle wait). Real spawn→editor-visible is **1.5 to 2.0 s**. Baseline Electron 963 MB renderer RSS vs my 272 to 415 MB: the baseline renderer had DevTools/probe state attached.
- **`ps` RSS is the wrong metric.** It counts shared pages and misses compressed and GPU/IOSurface memory (Electron GPU process: RSS 48 to 90 MB, `footprint` 391 to 498 MB). I use macOS `footprint` (phys_footprint) as the memory truth and report RSS only for comparison with the baseline.
- **`usedJSHeapSize` includes garbage.** Baseline web heap 61 → 114 MB is pre-GC. After GC: 26 to 27 MB open, 32 to 33 MB playing.
- Headless web has no real GPU/DPR, so it understates compositor memory. Probe overhead (counters, mutation observer) measured at about 0.5% CPU.
- Playing = 30 s window after 30 s of playback. Electron playing total here: 96 to 104% of one core (baseline 94%): renderer 58 to 64%, native host 24 to 23%, main 8 to 9%, GPU 6.5 to 7.8%.

## 1. Headline: what to fix first

| # | Item | Resource | Share | Fix | Expected saving |
|---|------|----------|-------|-----|-----------------|
| 1 | Level meters write DOM `style` ~60 Hz per row (97% of all DOM mutations) | CPU playing | Web 9,170 mutations/5 s, 8,928 meter writes. Electron 29,579/5 s, 28,974 meter writes (about 5,800/s). Style recalc 3.0 s (web) / 6.2 s (Electron) of 30 s | One canvas or `transform: scaleY` written from the single frame loop, drop `transition-all`, skip unchanged and off-screen rows | Electron renderer main thread 93% busy → est. 30 to 40%. Renderer CPU roughly halved; total Electron CPU −25 to −35 points |
| 2 | Native host preallocates 171.6 MiB `Core` + 96 MiB tap history + 24 MiB stage buffers regardless of project | Memory (host) | 238 MB of 1.5 GB footprint (16%); 309.8 MB mallocs in heap | Size to graph actually used, lazy tap history, 512-frame stage buffers, no double-Core on reconfigure | 238 → about 40 to 60 MB (−75%) |
| 3 | Electron renderer holds PCM it does not play: decoded AudioBuffer (33 MB) + 400 Float32Arrays in Maps (50.6 MB) | Memory (renderer) | 92 MB of 137 MB reachable heap | Skip `decodeAudioData` in desktop mode; byte-bound the waveform/page caches | −60 to −80 MB |
| 4 | Electron compositor memory: cc tiles 223 MB, canvases 34 to 75 MB, GPU IOSurface 259 MB + owned 191 MB | Memory | about 0.7 GB across renderer + GPU | Fewer/smaller canvases (18 × 4.2 MB at open), smaller tile budget, fewer layers | −200 to −400 MB |
| 5 | Solid prop-getter churn in Timeline panels and an ever-growing async promise chain | CPU, heap | Solid runtime 3.2 to 3.8% self; `flush` 5.9% inclusive; +3.2 MB leaked chain | Stop re-evaluating panel getters per tick; find the async memo that never settles | −2 to 4% CPU, −3 MB/min |
| 6 | One 3.17 MB main chunk (893 KB gz), parse+compile ≈ 85 ms, desktop and control code shipped to web | Load | Desktop-only code 7.5%, control stack 6.2%, effects UIs 6.7% of the chunk | Split desktop, control, effects, about; static mediabunny to lazy | Main chunk −25 to −30%; −25 to −40 ms boot parse |
| 7 | Scheduler churn: ~280 rAF callbacks/s (several loops) | CPU | FireAnimationFrame 2.8 to 3.0 s (web), 4.0 to 4.9 s (Electron) per 30 s | One loop in `src/lib/frame-loop.ts` | Part of item 1 |

## 2. Memory

### 2.1 Process-level (`footprint`, MB)

| Process | Web open | Web playing | Electron open | Electron playing | Notes |
|---|---|---|---|---|---|
| Renderer | 253 | 478 (peak 1075) | 243 to 256 | 601 to 641 (peak 925 to 935) | Spike is import/decode |
| GPU | n/a (RSS 82 to 112) | n/a | 498 | 391 to 493 | IOSurface 259 MB + owned graphics 191 MB; `ps` shows 48 to 90 MB |
| Browser/main | 118 (RSS) | 149 (RSS) | 84 | 72 to 79 | |
| Native audio host | n/a | n/a | 255 | 238 to 255 | Fixed preallocation |
| Utility | 51 to 55 (RSS) | 39 to 502 (RSS, a utility process spikes) | 9 | 9 + 49 | Extra utility during playback |
| **Total (footprint)** | | | ~1.1 GB | **~1.5 GB** | Baseline RSS total 1.68 GB |

### 2.2 Why RSS is about 10x the JS heap

JS heap is only 7 to 10% of renderer memory (web: 33 MB heap of 358 MB RSS; footprint 478 MB). Chromium memory-infra for the web renderer while playing: malloc 113 MB (the 33 MB decoded PCM lives in Blink external memory, not the V8 heap), PartitionAlloc 67 MB, V8 37 MB, blink_gc 25.6 MB, cc tile memory 25 MB, shared memory 41 MB, web cache 8.3 MB (the 6 MB main bundle as retained script source), canvases 4.2 MB. On top: shared libraries and __TEXT, and 5 to 6 separate processes (browser, GPU, network, utilities, audio) each at 30 to 100 MB. In Electron, cc tile memory 223 MB, partition_alloc 115 MB, malloc 102 MB, canvas 34 MB (75 MB at open), plus a GPU process at 391 to 498 MB footprint.

### 2.3 Web renderer, JS heap (reachable 75 MB open / 84 MB playing)

Evidence: `web/heap-summary-*.txt`, `/tmp/perf-profile/heap-web-*.heapsnapshot`.

| Item | Size | Share of reachable | Fix |
|---|---|---|---|
| `JSArrayBufferData` | 36 → 37 MB | 44% | Mostly the one decoded AudioBuffer, 32.96 MB (34,560,000 B). Inherent for Web Audio playback; web could stream or decode at the context rate only |
| code | 10 → 12.5 MB | 15% | Smaller bundle (section 5) |
| `ExternalStringData` | 8.15 MB | 10% | Main bundle source kept as a 6.05 MB two-byte string (non-Latin1 characters in source). Making the bundle pure Latin-1 halves it (−3 MB) |
| closures + Object | 5 + 3.5 MB | 10% | Solid computations |
| Playing growth +9 MB | | | A `Promise` holding a ~3.2 MB chain of nested `PromiseReaction`s whose handler is `node_modules/@solidjs/signals/dist/prod/core/async.js:453`. An async computation chain that grows per tick during playback. Find the async memo (suspects: `@tanstack/solid-query` reads in `useTimelineData.ts:186`, `settled-query.ts:15`) and keep it from chaining |

Audio graph (web, playing): 7 AudioHandlers, 2 AudioWorkletProcessors, 3 gains, 1 analyser, 2 AudioWorkletNodes, one 48 kHz context, 1 `decodeAudioData` call. DOM: 4,053 nodes (1,903 elements), 14 canvases (4.2 MB), about 800 listeners.

### 2.4 Electron renderer, JS heap (reachable 136.5 MB vs web 84 MB)

Evidence: `electron/heap-summary-playing.txt`.

| Item | Size | Share | Likely owner | Fix |
|---|---|---|---|---|
| Decoded `AudioBuffer` (renderer still decodes) | 32.96 MB | 24% | Web Audio load path; native host already plays from mmap'd files | Skip decode in desktop mode. −33 MB |
| **400 `Float32Array` in Maps** | **50.6 MB** | **37%** | Per-chunk caches holding `channels: Float32Array[]` (`packages/waveforms/src/asset-store.ts` chunk/record Maps, bounded by entry count only: `MAX_RECORD_CACHE_ENTRIES=32`, `MAX_CHUNK_CACHE_ENTRIES=64`; types `packages/waveforms/src/types.ts:23,28`) and/or `src/lib/desktop/native-timeline-page-manager.ts` per-page planes (~285, ~493). **Suspected, not confirmed**: the retaining path ends in an anonymous module-closure Map | Byte-bound (not entry-bound) cache; release pages after upload to host. −40 to −50 MB |
| 73 loose `Float32Array` | 8.5 MB | 6% | Same family | |
| code / ExternalStringData / closures | 12.3 / 7.2 / 5.4 MB | 19% | | Same as web |

### 2.5 Native audio host: 238 MB (Electron)

Evidence: `electron/heap-audio-host-playing.txt`, `vmmap-playing-audio-host.txt`. `Malloc Large` is 230 MB dirty in 5 regions; allocation sizes: **181,376 KB, 98,304 KB, 17,792 KB, 3,104 KB, 1,536 KB** (one each). These are fixed worst-case preallocations, independent of the project:

| Block | Source | Size | Fix |
|---|---|---|---|
| `new Core` | `native/audio-core/src/audio_core.cpp:14`, called from `native/audio-host-macos/src/audio-host.cpp:114` (`AudioHost::Configure`). Compiled `sizeof(Core)` = 171.6 MiB with `DAW_AUDIO_CORE_ENABLE_NATIVE_GRAPH_HOOKS` (114.3 MiB without). kMaximumGraphNodes=128, 512 live processors, ghost copies, spectral FFT buffers | 177 MiB | Allocate by used capacity (e.g. 64 nodes), lazily per processor type |
| Tap history | `audio_core_graph_render.cpp:15-26`: 192 slots × 2 ch × 65,536 frames × 4 B = 96 MiB, touched page by page to force residency | 96 MiB | Allocate on demand per tap; shorten history |
| Graph stage buffers | `audio_core_graph_render.cpp:7-31`: 3 stages × 128 nodes × 2 ch × max_frames × 4 B. apps/desktop sets maxFramesPerBlock 8192 (`native-vst3-editor-session.ts:54`) = 24 MiB; at 512 it would be 1.5 MiB | 17.4 MiB | Use the device block size |

`Configure` creates `next_core` before destroying the old one, so a reconfigure can briefly hold two Cores (footprint peak seen 255.7 MB; theoretical ≈ 2×). Clip PCM is **not** copied into the host heap: assets are `mmap`'d (`audio-host-assets.cpp:116`, mapped-file 67.5 MB, 32 MB resident). Expected after fix: 238 → about 40 to 60 MB. RSS (77 to 84 MB) hides this because the dirty pages are compressed.

### 2.6 Electron main process: 72 to 84 MB footprint (peak 149 MB), about 8 to 9% CPU

Normal Electron main plus control-socket and IPC work. `sample` shows 213/4,662 busy samples in the main thread: nothing hot. The 8 to 9% CPU is IPC (`preload.js:55` 0.2% in the renderer side), meter/progress frame forwarding and diagnostics. No fix worth making before items 1 to 4.

## 3. CPU while playing

### 3.1 Is audio rendered twice in Electron? **No.**

Renderer metrics while playing: AudioHandlers = 0, AudioWorkletProcessors = 0 (web: 7 / 2). Only the native host renders audio: thread `com.apple.audio.IOThread.client`, 1,322 busy of 3,772 samples. Hot frames: `render_sample_source_range` 294, `resample_source_frame` 263 (per-sample 32-tap Kaiser resampler, `audio_core_sources.cpp`, `kResamplerHalfTaps=16`), `process_graph` 191, `apply_mixer_frame` 136, `graph_edge_sample` 130, meter observe 42. The only duplicate is the decoded 33 MB AudioBuffer in the renderer (memory, section 2.4), not CPU.

### 3.2 Renderer main thread

| Target | Main thread busy | Idle | JS (self) | Native "(program)" |
|---|---|---|---|---|
| Web | ~36% (1,579/4,400 samples) | 66% | ~7% of wall | 26% |
| Electron | ~93% | 33% | main bundle 6.1%, Solid 3.8%, GC 3.4% | 52.6% (style/layout/IPC) |

Chrome trace over 30 s playing:

| Event | Web | Electron |
|---|---|---|
| UpdateLayoutTree | 3.05 to 3.39 s (2,460 passes, ~1.3 ms) | 6.2 to 6.4 s (4,048 to 4,366, ~1.5 ms) |
| FireAnimationFrame | 2.8 to 3.0 s (8.4k callbacks, ≈280/s) | 4.0 to 4.9 s (5.2k) |
| FunctionCall | 7.9 to 8.5 s | 7.2 to 8.4 s |
| Layout / Paint / HitTest | 0.52 / 0.34 / 0.51 s | 0.6 to 0.7 / 0.55 to 0.67 / 0.55 to 0.6 s |
| Minor GC | 0.53 s (109 scavenges) | 1.0 to 1.3 s (137 to 145) |
| Major GC | 0.10 to 0.13 s | 0.28 to 0.36 s |

Ranked renderer CPU (evidence: `web/cpu-play.txt`, `electron/cpu-play.txt`, `*/play-mutations.json`):

| Rank | Source | Share | Evidence | Fix | Expected saving |
|---|---|---|---|---|---|
| 1 | **Meter bar DOM writes.** `div.absolute.bottom-0.w-full.transition-all.duration-75` height% in `src/components/timeline/TrackMeter.tsx:20-27`: 31 tracks + master × 2 channels × ~60 Hz. `transition-all` restarts a CSS transition on every write | 97% of mutations. Drives UpdateLayoutTree (6.2 s) and most "(program)" 52.6% | 29,579 mutations / 5 s in Electron | `transform: scaleY` or one canvas, written in the shared frame loop; no transition; skip unchanged quantized values and virtualized rows | Style recalc and rAF time by about 70%: Electron renderer ≈ 60% → 25 to 30% of a core |
| 2 | Solid reactive flush: `scheduler.js:690/1257`, `core.js:122/947` | 3.2% self (web), 5.9% inclusive | cpuprofile | Getters in the panels re-evaluate every tick: `get panels` at `Timeline.tsx:2835`, `timeline-chrome.tsx:47`, `timeline-panels.tsx:164/216/227` (≈2.4%), `useTimelineData.ts:186` 1.6%, `MasterSidebarRow.tsx:74/179`, `TrackSidebar.tsx:894`, `desired-playback-state.ts:406`, `effect-row-instrument-params.ts:15`, `create-persisted-effect-state.ts:79/148` | −2 to 4% |
| 3 | Playhead follow: `useTimelineFollow.ts:32` (the effect reading `playheadSec()` every frame) | 1.8% (745 ms self, Electron) | cpuprofile | Update scroll only when the playhead leaves the visible range, not every tick | −1.5% |
| 4 | GC from 109 to 145 scavenges | 1.4% (web) / 3.4% (Electron) | trace | Falls out of items 1 to 3 (fewer allocations) | −1 to 2% |
| 5 | `@tanstack/solid-query` `isPending`/`isLoadingError` getters, `settled-query.ts:15` | 0.4 to 0.5% | cpuprofile | Read once per frame owner, not per tick | −0.4% |
| 6 | zod `parse` in the tick path | 0.3% | cpuprofile | Remove parsing from hot path | −0.3% |
| 7 | Multiple rAF loops (33 rAF users in `src/`; only `frame-loop.ts` claims to be the one loop; trace shows ≈280 callbacks/s) | part of FireAnimationFrame | trace | Route all through `src/lib/frame-loop.ts` | with item 1 |

### 3.3 Other processes (Electron playing)

| Process | CPU | Where |
|---|---|---|
| Native host | 22.7 to 23.8% | IO thread: resampler, graph, mixer (3.1). Control-write threads ≈5 to 6% of samples (progress/meter frame encoding, `DrainScheduleProgress`, `WriteU32`). Fix: batch meter frames at display rate, not every callback. Pre-resample at import (rate match) removes `resample_source_frame` ≈20% of IO-thread busy time when file rate = device rate |
| Main | 8 to 9% | IPC, no hot frames |
| GPU | 6.5 to 7.8% | CVDisplayLink + VizCompositor, scales with meter repaints (item 1) |

Realtime budget is fine: baseline p50 callback 2.10 ms of 10.7 ms, 0 misses. The native host is not the CPU problem; the renderer is.

## 4. Load and start time

### 4.1 Web (cold, cache disabled, local server)

First paint 37 ms, FCP 152 ms, DOMContentLoaded 138 ms, load 143 ms, "New project" visible about 326 ms, editor ruler about 402 ms. These include 15 to 60 ms harness polling; the baseline's 581/657 ms includes more. Evidence: `web/load-timing.json`, `web/cpu-load.txt`.

| Phase | Time | Notes |
|---|---|---|
| Fetch all JS (local) | ~13 ms | Real network would add transfer of 893 KB gz |
| Background parse of main chunk | 50.5 ms (of 84 ms total parse) | perf-runtime 12.9, src 8.0, id3 6.1, solid 3.2 |
| Module evaluate | 34.9 ms (21 + 13.8) | |
| Compile | 8.9 ms (700 events) | |
| v8.callFunction | 107 ms (343 calls) | Solid runtime 37 ms self, zod 13 ms, hooks 10 ms |
| Style/layout | 11 ms | |
| Auth/Convex network at boot | `/api/convex-auth/token`, `/api/default-samples`, `/api/auth/get-session` | On the boot path; ~17 TanStack Query 300 s gc timers installed at boot |
| PWA | SW registration chunk at ~105 ms | 65 precache entries, 5.7 MB |

Expected saving: parse + evaluate ≈ 120 ms of a ≈ 400 ms path; splitting the chunk by 25 to 30% saves 25 to 40 ms parse/compile, deferring auth/default-samples fetches off the first paint saves a round trip on slow networks (not measurable on localhost).

### 4.2 Electron spawn → interactive

3 runs; times in ms after spawn (`DAW_BENCHMARK_STARTUP_TRACE=1`, `electron/startup.json`):

| Stage | ms | Delta |
|---|---|---|
| Electron boot → app code | 293 to 541 | ≈300 (not ours) |
| native helper self-test | +10 to 14 | cheap |
| before-socket → after-socket (artifacts, plugin catalog, spool, audio.start, IPC, menu) | 411 to 622 | 100 to 140 |
| window-created | 527 to 770 | |
| window-loaded | 999 to 1,230 | **≈460 from window-created: renderer parse/eval** (DCL 465 to 485 ms vs 138 ms on web) |
| New project landing | 1,006 to 1,230 | |
| Editor ruler | 1,524 to 2,019 | ≈500 to 1,000 after landing (includes my retry polling) |
| FCP | 568 to 632 | `daw://` response 56 to 66 ms |

Real 1.5 to 2.0 s vs 5.07 s baseline: the 3 s gap is harness. Where real time is saveable: (a) renderer load ≈ 460 ms, dominated by the same 3.17 MB chunk (3.3× slower than web because of sandbox, preload, 12-core contention): splitting and V8 code cache for `daw://` assets (none configured; `main.ts:53` registers the scheme without a code-cache path) could cut this by 150 to 250 ms; (b) main-process init ≈ 250 to 300 ms: start the window and renderer load in parallel with native helper, artifacts and plugin catalog, since the renderer does not need the audio host to paint: −100 to −150 ms; (c) the editor mount ≈ 500 ms after landing.

### 4.3 Bundle composition (main chunk `index-B8BIuAQI.js`: 3,170,188 B, 893 KB gz; 6.14 MB rendered pre-minify)

| Group | Rendered | Share | Lazy-load candidate |
|---|---|---|---|
| `src/components/timeline` | 725 KB | 11.8% | Keep (needed) |
| `packages/audio-engine` | 645 KB | 10.5% | Core; defer effects/instruments not on the project |
| `src/hooks` | ~620 KB | 10.1% | Keep |
| **`src/lib/desktop/*`** | **460 KB** | **7.5%** | **Yes: desktop-only, shipped to web** (`native-playback-controller.ts` 115 KB, `native-processor-state-owner.ts` 62 KB, `native-schedule-coordinator.ts` 46 KB, `attached-host-controller.ts` 34 KB) |
| `src/components/effects` | 410 KB | 6.7% | Yes: effect UIs and `Synth.tsx` (62 KB) on first open |
| Control stack (`packages/control*`, `local-control`) | 378 KB | 6.2% | Yes: `planner.ts` 72 KB; load on first agent/control use |
| Solid/router/query/kobalte | 501 KB | 8.2% | Keep |
| Convex + better-auth | 162 KB | 2.6% | Defer until a cloud project or sign-in |
| Dashboard + routes | 193 KB | 3.1% | `about.tsx` 45 KB is in the main chunk: router `autoCodeSplitting: false`, so every route is in the entry. Enable it |
| `src/lib/export` | 117 KB | 1.9% | Yes; `export-mixdown` is already lazy, its callers are not |
| midi | 122 KB | 2.0% | On first MIDI use |

Other chunks: `src-*.js` 323 KB (shared + zod), `id3-*.js` 348 KB (mediabunny, statically imported at boot even though only import/export use it), `output-format` 35 KB, `solid` 72 KB, `clip-fades` 38 KB, `recording-writer-worker` 105 KB. Build warns `INEFFECTIVE_DYNAMIC_IMPORT` for `src/lib/local-assets.ts` (imported dynamically in `sampled-instrument-region-loader` but statically by 5+ other modules), so that split never happens. Together desktop + control + effects + about + export ≈ 1.5 MB rendered ≈ 25%; the id3/mediabunny chunk (348 KB) is a further boot-time parse that import-time loading would avoid.

## 5. Recommendations in order (shortest path to ≥2x)

1. **Meter rendering** (CPU): single frame-loop writer, transform/canvas, no transitions. Biggest CPU item in both targets and also reduces GPU and GC.
2. **Native host allocation** (memory): −180 to −200 MB, a single-file C++ change set.
3. **Electron renderer buffers** (memory): skip decode, byte-bound waveform/page caches: −80 to −120 MB.
4. **Compositor memory** (memory): canvases at open (18 × 4.2 MB), tile budget, layers: −200 to −400 MB.
5. **Code-split + lazy-load** (load): desktop, control, effects, export, about, mediabunny, auth. Fix the `local-assets.ts` dynamic import. Enable router auto-splitting.
6. **Start the Electron window earlier** (load): parallelize BrowserWindow load with native init.
7. **Solid churn and promise-chain leak** (CPU, heap): panel getters, `async.js:453` chain, `useTimelineFollow.ts:32`.

Combined, items 1 to 4 plausibly take Electron playing from about 1.5 GB footprint and about 100% CPU to 0.7 to 0.8 GB and 40 to 50%. These are estimates from the proportions above, not measured results.

## 6. Not confirmed

- The owner of the 400-Float32Array Map (section 2.4) is inferred from the retaining path and source; no constructor-chain proof. Verify with `getWaveformCacheSizes()` or an allocation sampling profile before changing code.
- Main-process JS could not be profiled: `--inspect` is fused off in the packaged app. I used `sample`, which shows it mostly idle.
- Baseline-vs-mine differences in absolute CPU/RSS come from different harnesses; the ratios between components are the reliable output.
