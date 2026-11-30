# Sample memory E2E

How much instrument sample PCM the browser core holds. Chromium, the production WasmAudioWorkletBackend, a real AudioContext at 48000 Hz. PCM is registered as the portable startup registers instrument samples: planarPcm (portable-playback-assets.ts) then session.registerAsset, which clones the planes to the worklet and copies them into the WASM heap (256.00 MiB, fixed, no growth).

**Machine caveat**: measured on a shared Mac while other work may have been running. Wall times are provisional. Byte thresholds belong to the WASM heap and repeat exactly.

## One stereo 48 kHz asset

Main-thread heap is performance.memory.usedJSHeapSize (crossOriginIsolated: false, measureUserAgentSpecificMemory present: false, so it was not usable). The value is coarse and did not move across any registration: before, right after postMessage (the structured clone exists by then) and after the reply are equal in every row. The 60 s row starts higher only because its AudioBuffer was created first. So this counter cannot confirm or refute the briefly doubled copy.

What the code and the capacity numbers do show: the 2 s control timeout was never close (registrations took milliseconds); the copy in the WASM heap is a single one (24 assets of 10 s fit in the heap that also accepts one 91 MiB asset), so the doubling is the sender-side structured clone and the worklet-side message copy, which live outside the 256 MiB heap and were not measurable here.

| Length | PCM MiB | Result | Wall ms | Heap before MiB | After dispatch MiB | Peak MiB | After MiB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 s | 0.37 | registered | 0.8 | 12.24 | 12.24 | 12.24 | 12.24 |
| 10 s | 3.66 | registered | 2.6 | 12.24 | 12.24 | 12.24 | 12.24 |
| 60 s | 21.97 | registered | 6.4 | 38.34 | 38.34 | 38.34 | 38.34 |

## Capacity

- Session with a Sampler graph, then 10 s stereo assets (distinct ids) until the core refuses: **24 assets accepted, 92160000 bytes (87.89 MiB)**, then capacity-exceeded. The fill took 25 ms. The Sampler's own 1 s mono asset is registered first (1 graph asset) and is not in that count.
- Largest single asset on an empty session (bisected in 1 MiB steps): **90 MiB accepted, 91 MiB rejected**.
- Asset-count cap, with 64-frame mono assets: **256 accepted**, then capacity-exceeded. 24 10 s assets stay below it, so bytes bind first for 10 s samples; short samples hit the count cap first.
- After the refusal a 0.1 s asset registered: registered. The session reported 0 faults.

## The session still plays after the threshold

A note on the already-registered Sampler sample, after the refusal: silent before the note: true, peak while held: 0.5000 (sound is above 0.0001), silent from 1.2 s after release: true.

## Recommended browser sample budget

**47185920 bytes (45 MiB)** of decoded instrument PCM across all instruments in a project, 50% of the largest single asset the core accepted (90 MiB, the usable heap).

Headroom is half of the usable heap. What the other half has to hold, none of it measured here:

- The paged-source pool for clip assets: 128 slots of 16,384 frames in 2 channels is 16 MiB (portable-wasm-protocol.ts, audio_core.h). Whether it sits inside the 256 MiB heap or in the core struct was not measured; the budget assumes the worst case.
- Clip assets registered from a decoded buffer instead of a descriptor go through the same registerAsset and the same heap.
- An adoption registers the changed assets in the live session before the old ones are released (portable-browser-playback-controller.ts, registerGraphAsset in the adoption path), so a replaced sample exists twice for a moment in one heap. A full rebuild opens a new session, which is a new WASM instance with its own 256 MiB heap, so it does not compete with the old session for this heap.
- The heap does not grow and a large asset needs one contiguous block, so a heap filled to the brim fails on the next large registration even when the bytes add up.

At 48 kHz the budget is about 2 minutes of stereo or 4 minutes of mono sample material per project. The budget is not enforced yet: it is the input for the budget and error UI step.

Checks: 10 of 10 passed.
