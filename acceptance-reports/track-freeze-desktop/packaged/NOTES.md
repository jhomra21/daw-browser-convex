# Packaged Track Freeze campaign: notes

Companion to `report.md` and `results.json` (written by `tools/acceptance/track-freeze-packaged.ts`). Steps 1 to 7.

## Outcome

Final run on a scratch merge of `freeze-fixes` (`freeze-docs` plus the fixes below) and the harness commits of `freeze-packaged-evidence`. All 17 steps pass: 1, 1b, 2, 3, 4, 5a, 5b, 5c, 5d, 6a to 6d, 7a, 7b, 7c, 7d. Step 6 last audible sample after onset: 13.11 s expected and 13.11, 13.49, 13.23 s measured at 108 BPM (6a, 6b, 6c); 10.91 s expected and 11.04 s at 132 BPM (6d). The first run (`freeze-docs` alone) failed 5b, 6a to 6d and 7c.

## Build under test

- Package `apps/desktop/out/@daw-browser-desktop-darwin-arm64`, built with `VITE_CONVEX_URL=https://freeze-campaign.invalid` (the worktree has no `.env`; local projects do not use Convex). Wasm, native and package builds were cached and took 1 to 6 s each. Hashes in `results.json`.
- Trust, scan and insert of ValhallaSupermassive go through the product UI. Freeze runs through the real Cmd+Option+Shift+F key event, Bounce through the track context menu (right click on the header, "Bounce Track in Place"), undo through Cmd+Z.
- The backup archive is written by the product's `exportDawProjectArchive` called from the packaged renderer (the native File menu and its save panel cannot be driven over CDP).
- The browser half runs in headless Chromium for Testing on `dist/client`, with an AudioWorklet tap on the destination.
- Step 7 runs in a second app launch with a fresh project built the same way as the frozen one (no freeze), so 7a first checks that its live export is bit-identical to export A.

## Results in numbers

- Export A (live): peak 0.94719, RMS 0.10091, audible tail. Export B (frozen), first 12 s: bit-identical to A (residual -999 dB); after 12 s A rings on and B is silent.
- 5c browser mix at the frozen tempo: peak 0.899, RMS 0.107. 5d frozen track alone against the freeze asset: residual -152 dB after the 1.25 gain fit (1/0.8 track volume).
- 7b Bounce: 1.6 s. Same track id, renamed "Freeze Lead (Bounce)", kind audio, no devices, two audio clips (0 to 2 s and 2 to 12 s), no freeze record left. 7d: Cmd+Z restores "Freeze Lead", the external-vst3 and instrument rows and the MIDI clip.
- Step 6: start delay from the Space key to the first audible sample at 120 BPM 100 to 170 ms. At 108 BPM 0.5 s (quiet machine) to 1.4 s (loaded machine); at 132 BPM 2.7 s to 5.1 s. These grow with machine load (the machine ran at load average 20 to 45 during the later runs, from another worker's fuzz), so read them as upper-bound samples, not as a figure.

## Problems found, and what became of them

1. **5b "Frozen · needs refreeze" on a frozen VST3 track: fixed in `freeze-fixes`.** `readLocalFrozenFingerprints` (`src/lib/freeze/read-local-frozen-tracks.ts:30-34`) read the track's fingerprint without the plug-in records the freeze hashed (`freeze-controller.ts:240`, hashed at `local-track-freeze-fingerprints.ts:52`). Flatten (`flatten-track.ts:84`) and undo of a freeze (`track-freeze-entry.ts:65`) had the same stale read. They now use `readLocalFrozenTrackFingerprints`. Convex projects hold no VST3 and hash `vst3: []` on both sides (`convex/trackFreezeFingerprints.ts`), so the cloud path needed no change.
2. **7c export after Bounce failed: fixed (also on `fix-native-export-shared-stretch-source` from `origin/master`).** It is a master bug: any two stretch-warped clips of one source with different prepared artifacts hit it. `nativeAssets` (`src/lib/export/native-offline-render-plan.ts:118`) keyed each mapped source by the clip's source asset, and `export-native-sources.ts:30-36` rejected the two artifacts as inconsistent. A prepared artifact is now its own mapped source, as in native playback.
3. **6a to 6d tail at slower tempi: fixed in `freeze-fixes` (a product change, not a harness error).** Clips stay fixed in seconds, so at 108 BPM the 2 s phrase clip read only 1.8 s of its 2 s body, `reachesBodyEnd` was false and no tail clip was derived (`apply-track-freezes.ts`): the frozen track went silent at 2 s while the unfrozen track rings on. A clip that spans its window at the freeze tempo now keeps the tail, from the clip end, read from the file's body end and stretched. At 132 BPM nothing changed; the earlier 9 s there was the capture cut short by the wait for the stretch. A second defect surfaced by the new tail: a clip reading to the end of its file at a slower tempo got a trim one frame past its stretched frames (`audio-stretch-read-plan.ts`), refused as invalid segment metadata; the target frame count now covers the trim. The informational export test (frozen at 120 vs unfrozen, both exported at 108 BPM) reports last audible 33.25 s frozen vs 33.03 s live and a null residual of -4.3 dB (not asserted; the stretch is not the live render). Step 6 now expects the end at 2 s + 10 s of tail / ratio = 13.11 s at 108 BPM.
4. **Control host stops answering `snapshot-v2` after the first commit** (seen on 2026-12-03 between 10:04Z and 10:19Z on `freeze-bounce`, `origin/master` and `4e7d1a6f7`). Every `snapshot-v2` after one `track.create` failed with deadline-exceeded or unavailable until a page reload, while `capabilities-v2` and `host status` kept answering. It did not reproduce afterwards, including three full runs. The pattern fits a reload operation that never settles in `useLocalTimelineMediaRecovery.ts` `reloadLocalTimeline` (the `reloadTail` chain, awaited by `attached-host-controller.ts:488-505`), but I never caught it failing, so the root cause is unconfirmed and no fix exists.
