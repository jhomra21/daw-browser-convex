# Packaged native instrument paging acceptance

**Build identity:** app.asar 6029036 bytes, mtime 2026-11-30 11:08:00; native host 1393176 bytes.

**Overall:** PASS (12/12 passing cells).

| Device | Fixture | Mode | Result |
|---|---:|---|---|
| granular | 8s | native live | PASS |
| granular | 8s | native export | PASS |
| granular | 180s | native live | PASS |
| granular | 180s | native export | PASS |
| sampler | 8s | native live | PASS |
| sampler | 8s | native export | PASS |
| sampler | 180s | native live | PASS |
| sampler | 180s | native export | PASS |
| drum-rack | 8s | native live | PASS |
| drum-rack | 8s | native export | PASS |
| drum-rack | 180s | native live | PASS |
| drum-rack | 180s | native export | PASS |

Exports used the product's `host export` control operation with an explicit destination file, because a native Save-panel automation route was not available to this harness. The WAV exporter remains the packaged product host and renders the native offline graph.

## Failure analysis

Each cell retains the imported audio clip and mutes its audio track through the control platform, leaving the instrument as the only audible marker source while still exercising the multi-asset project. The nine-hour hang came from unbounded `daw-control` child exit and pending CDP work; all CLI subprocesses now have kill-on-timeout, and CDP, fetch, WebSocket, per-cell, and global waits are bounded. Timestamped log: `packaged-harness-2026-11-30T17-42-23.021Z-c00c0709.log`.

The earlier 0.8-second shutdown was the harness ReferenceError above, not a packaged-app crash, single-instance conflict, wrong CDP target, or missing environment variable. The observed clock_gettime sample alone does not prove a JavaScript tight loop. The harness's polling loops already slept 200/250 ms; the definite hang risks were its unbounded CLI-exit and CDP promises, now hard-bounded. The corrected packaged matrix verifies canonical project state after renderer reload. Any product failure is described per cell with its screenshot, diagnostics, native event log, and source boundary; no production source was changed.

Live captures use the existing opt-in post-master native tap. Each cell runs in its own disposable profile and is quit through `window.close()`; the tap WAV is finalized by normal host teardown. Screenshots are captured with CDP `Page.captureScreenshot`, not OS-window screenshots.

## Cell details

### granular, 8s, native live: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"2af525267cde23d3a565e0a3b5aab5fcccefec358ec89f1b731dc7e0620b3be8","fixtureFrames":384000,"fixtureSampleRate":48000,"fixtureChannels":2,"nativeRejections":0,"liveCaptureFrames":407552,"liveCaptureFinite":true,"liveCaptureNonzero":true,"liveCaptureRms":0.02824672487019556,"liveLateMarkerLeft":0.08704774834164887,"liveLateMarkerRight":0.12851044418239024,"liveLateMarkerDistinctStereo":true,"liveTapTerminalValid":true}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-live/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-live/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-live/host-diagnostics.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-live/native-events.jsonl`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-live/output-32029-4.wav`

### granular, 8s, native export: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"2af525267cde23d3a565e0a3b5aab5fcccefec358ec89f1b731dc7e0620b3be8","fixtureFrames":384000,"fixtureSampleRate":48000,"fixtureChannels":2,"exportFrames":384000,"exportFinite":true,"exportNonzero":true,"exportRms":0.029100067877365264,"exportLateMarkerLeft":0.08704774834164887,"exportLateMarkerRight":0.12851044418239024,"exportLateMarkerDistinctStereo":true,"exportBytes":3072044,"exportSha256":"d97c0937d923c117fecbe9babda9c53f1c590a4b058506ebe8ad1bff4a62ab3c"}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-export/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-export/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-export/mixdown.wav`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-export/export-request.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-8s-export/native-events.jsonl`

### granular, 180s, native live: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"25b30c4e9d14cc403cfd3d67e3d777697fa0bcf9a5db108776598d8ae89f15ec","fixtureFrames":8640000,"fixtureSampleRate":48000,"fixtureChannels":2,"nativeRejections":0,"liveCaptureFrames":8654848,"liveCaptureFinite":true,"liveCaptureNonzero":true,"liveCaptureRms":0.006128756111042486,"liveLateMarkerLeft":0.08703667643438162,"liveLateMarkerRight":0.12847162919302793,"liveLateMarkerDistinctStereo":true,"liveTapTerminalValid":true}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-live/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-live/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-live/host-diagnostics.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-live/native-events.jsonl`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-live/output-32234-4.wav`

### granular, 180s, native export: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"25b30c4e9d14cc403cfd3d67e3d777697fa0bcf9a5db108776598d8ae89f15ec","fixtureFrames":8640000,"fixtureSampleRate":48000,"fixtureChannels":2,"exportFrames":8640000,"exportFinite":true,"exportNonzero":true,"exportRms":0.006134020040909192,"exportLateMarkerLeft":0.08703667643438162,"exportLateMarkerRight":0.12847162919302793,"exportLateMarkerDistinctStereo":true,"exportBytes":69120044,"exportSha256":"e50a55e5cb54d444e7adf879a728dcd4cbf7e43e24d1904d43a0879a16877ff4"}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-export/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-export/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-export/mixdown.wav`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-export/export-request.json`, `2026-11-30T17-42-23.021Z-c00c0709/granular-180s-export/native-events.jsonl`

### sampler, 8s, native live: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"2af525267cde23d3a565e0a3b5aab5fcccefec358ec89f1b731dc7e0620b3be8","fixtureFrames":384000,"fixtureSampleRate":48000,"fixtureChannels":2,"nativeRejections":0,"liveCaptureFrames":417280,"liveCaptureFinite":true,"liveCaptureNonzero":true,"liveCaptureRms":0.12511982328871085,"liveLateMarkerLeft":0.2982847716098206,"liveLateMarkerRight":0.2977113344592563,"liveLateMarkerDistinctStereo":true,"liveTapTerminalValid":true}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-live/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-live/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-live/host-diagnostics.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-live/native-events.jsonl`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-live/output-34410-4.wav`

### sampler, 8s, native export: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"2af525267cde23d3a565e0a3b5aab5fcccefec358ec89f1b731dc7e0620b3be8","fixtureFrames":384000,"fixtureSampleRate":48000,"fixtureChannels":2,"exportFrames":384000,"exportFinite":true,"exportNonzero":true,"exportRms":0.13042903918241294,"exportLateMarkerLeft":0.2982847716098206,"exportLateMarkerRight":0.2977113344592563,"exportLateMarkerDistinctStereo":true,"exportBytes":3072044,"exportSha256":"f3ead459f763b0dc6010f3f3d2e2db2c440a32184d5fbce95e61f6b41a7b6971"}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-export/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-export/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-export/mixdown.wav`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-export/export-request.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-8s-export/native-events.jsonl`

### sampler, 180s, native live: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"25b30c4e9d14cc403cfd3d67e3d777697fa0bcf9a5db108776598d8ae89f15ec","fixtureFrames":8640000,"fixtureSampleRate":48000,"fixtureChannels":2,"nativeRejections":0,"liveCaptureFrames":8667648,"liveCaptureFinite":true,"liveCaptureNonzero":true,"liveCaptureRms":0.1272133590303857,"liveLateMarkerLeft":0.2982847716098206,"liveLateMarkerRight":0.2977113344592563,"liveLateMarkerDistinctStereo":true,"liveTapTerminalValid":true}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-live/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-live/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-live/host-diagnostics.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-live/native-events.jsonl`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-live/output-34723-4.wav`

### sampler, 180s, native export: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"25b30c4e9d14cc403cfd3d67e3d777697fa0bcf9a5db108776598d8ae89f15ec","fixtureFrames":8640000,"fixtureSampleRate":48000,"fixtureChannels":2,"exportFrames":8640000,"exportFinite":true,"exportNonzero":true,"exportRms":0.1274167378317478,"exportLateMarkerLeft":0.2982847716098206,"exportLateMarkerRight":0.2977113344592563,"exportLateMarkerDistinctStereo":true,"exportBytes":69120044,"exportSha256":"d4ff1945f0de56753fb1a5f1671241830f383a5c451f92ebf101b3c996d9320b"}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-export/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-export/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-export/mixdown.wav`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-export/export-request.json`, `2026-11-30T17-42-23.021Z-c00c0709/sampler-180s-export/native-events.jsonl`

### drum-rack, 8s, native live: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"2af525267cde23d3a565e0a3b5aab5fcccefec358ec89f1b731dc7e0620b3be8","fixtureFrames":384000,"fixtureSampleRate":48000,"fixtureChannels":2,"nativeRejections":0,"liveCaptureFrames":412672,"liveCaptureFinite":true,"liveCaptureNonzero":true,"liveCaptureRms":0.12583769144840332,"liveLateMarkerLeft":0.2982847716098206,"liveLateMarkerRight":0.2977113344592563,"liveLateMarkerDistinctStereo":true,"liveTapTerminalValid":true}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-live/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-live/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-live/host-diagnostics.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-live/native-events.jsonl`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-live/output-36890-4.wav`

### drum-rack, 8s, native export: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"2af525267cde23d3a565e0a3b5aab5fcccefec358ec89f1b731dc7e0620b3be8","fixtureFrames":384000,"fixtureSampleRate":48000,"fixtureChannels":2,"exportFrames":384000,"exportFinite":true,"exportNonzero":true,"exportRms":0.13045106576176485,"exportLateMarkerLeft":0.2982847716098206,"exportLateMarkerRight":0.2977113344592563,"exportLateMarkerDistinctStereo":true,"exportBytes":3072044,"exportSha256":"a1536a726f97052a6f056a38ff1561ee0e59badb1b523aa3d6190728cdd7c419"}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-export/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-export/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-export/mixdown.wav`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-export/export-request.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-8s-export/native-events.jsonl`

### drum-rack, 180s, native live: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"25b30c4e9d14cc403cfd3d67e3d777697fa0bcf9a5db108776598d8ae89f15ec","fixtureFrames":8640000,"fixtureSampleRate":48000,"fixtureChannels":2,"nativeRejections":0,"liveCaptureFrames":8655360,"liveCaptureFinite":true,"liveCaptureNonzero":true,"liveCaptureRms":0.12730463059229605,"liveLateMarkerLeft":0.2982847716098206,"liveLateMarkerRight":0.2977113344592563,"liveLateMarkerDistinctStereo":true,"liveTapTerminalValid":true}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-live/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-live/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-live/host-diagnostics.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-live/native-events.jsonl`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-live/output-37125-4.wav`

### drum-rack, 180s, native export: PASS

- Assertions completed.
- Metrics: `{"fixtureSha256":"25b30c4e9d14cc403cfd3d67e3d777697fa0bcf9a5db108776598d8ae89f15ec","fixtureFrames":8640000,"fixtureSampleRate":48000,"fixtureChannels":2,"exportFrames":8640000,"exportFinite":true,"exportNonzero":true,"exportRms":0.1274177400154017,"exportLateMarkerLeft":0.2982847716098206,"exportLateMarkerRight":0.2977113344592563,"exportLateMarkerDistinctStereo":true,"exportBytes":69120044,"exportSha256":"c359bd4f69ab3191db967fdd7da98b4149e4d83e0bd407efe014149a5fb0d47d"}`
- Evidence: `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-export/project-snapshot.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-export/device-pane.png`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-export/mixdown.wav`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-export/export-request.json`, `2026-11-30T17-42-23.021Z-c00c0709/drum-rack-180s-export/native-events.jsonl`

## Zero-capture diagnosis

The prior 180-second sampler capture was a genuine all-zero callback output, but its evidence did not prove the instrument reached native-ready or that MIDI events were admitted. Prior host diagnostics showed `installedAssets: 2`, `lastRejectedInstrumentEventCount: 0`, `rejectedBlocks: 0`, and no instrument admission log in `native-45990.jsonl`. Those facts do not prove sample state ACK or notes reached the host. The scripted run records the ready pane, callback tap, host diagnostics, and native event stream independently; where it fails, see the matching cell's evidence before assigning a production root cause.
