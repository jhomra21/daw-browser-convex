# Sample budget E2E

Browser aggregate budget: 47185920 bytes. Chromium, the real sampled instrument session (Sampler and Drum Rack share one budget), the real Sampler and Drum Rack panes, and the real live-note hooks over the portable controller and WASM core. The decoder generates tone pages of the declared length instead of reading a file.

Track A holds a 30 s stereo 48 kHz sample (11520000 bytes) and plays it. Track B then gets a 120 s sample (46080000 bytes), which does not fit beside it.

- Sampler pane error: Not enough sample memory. This sample needs 44 MB, and the project's instruments are already using 11 of the 45 MB the browser engine can hold. Remove or shorten other samples.
- Drum Rack pad pane error: Not enough sample memory. This sample needs 44 MB, and the project's instruments are already using 11 of the 45 MB the browser engine can hold. Remove or shorten other samples.
- Track A output peak before / after the failed load: 0.5000 / 0.5000 (sound is above 0.0001); session faults: 0

![Sampler pane over budget](sampler-error.png)

| Check | Result |
| --- | --- |
| a-loads | pass |
| a-plays-before | pass |
| replaced-a-loads | pass |
| b-loads-over-cached-region | pass |
| unused-a-region-evicted | pass |
| a-short-still-ready | pass |
| a-restored-over-cached-regions | pass |
| b-over-budget-rejects | pass |
| b-error-shown-in-pane | pass |
| b-state-is-error | pass |
| a-stays-ready | pass |
| a-plays-after-b-over-budget | pass |
| removing-b-sample-clears-error | pass |
| a-plays-after-b-removed | pass |
| pad-over-budget-rejects | pass |
| pad-error-shown-in-pane | pass |
| a-stays-ready-beside-pad | pass |
| a-plays-after-pad-over-budget | pass |
| removing-pad-sample-clears-error | pass |
| b-error-shown-again | pass |
| no-faults | pass |

Checks: 21 of 21 passed.
