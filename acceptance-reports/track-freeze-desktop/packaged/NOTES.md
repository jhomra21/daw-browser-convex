# Packaged Track Freeze campaign: notes

Companion to `report.md` and `results.json` (written by `tools/acceptance/track-freeze-packaged.ts`). Steps 1 to 7.

## Outcome

Run on branch `freeze-packaged-evidence` = `origin/freeze-docs` (`6699edf9f`) plus the harness. Steps 1 to 5a, 5c, 5d, 7a, 7b and 7d pass. Four product problems fail the rest (below). The "repository is disposed" bug of the first run is gone: no dialog in any step 6 run, and non-silent output at 108 and 132 BPM.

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

## Problems found (not fixed here)

1. **5b: "Frozen · needs refreeze" right after a Freeze of a VST3 track.** It shows in the packaged desktop app too (screenshot 03) and in the restored browser project (04). `freezeChanges` compares the stored `lockedInputsFingerprint` with `readLocalTrackFreezeFingerprints(projectId, track)` which `readLocalFrozenFingerprints` (`src/lib/freeze/read-local-frozen-tracks.ts:30-34`) calls without the plug-in list. The freeze stores the fingerprint computed with `vst3` (`freeze-controller.ts:240`), and `vst3` is part of the hash (`local-track-freeze-fingerprints.ts:52`), so a VST3 track can never read as unchanged. Not verified by a patch.
2. **7c: export after Bounce fails** with "Native export mapped source ... resolves inconsistently." (`src/lib/export/export-native-sources.ts:30-36`). A temporary debug message showed the head and the tail clip of one bounced asset map to the same `sourceAssetKey` with different frame counts (480000 vs 96000) and different prepared Stretch artifact ids, which the check rejects. Both bounced clips keep warp on (`audioWarp` stretch, source 120 BPM). Not verified by a patch.
3. **6a to 6d: the frozen tail goes missing at 108 BPM.** The captured output is non-silent but the last audible sample is at about 2 s, where 13.3 s is expected (12 s of frozen audio at 1.11x). At 132 BPM it lasts 9 to 11 s (expected 10.9). Likely the "prepare frozen stretch ahead of play, silent when not ready" path under load (commit 34ea73c4c); not confirmed. The step 6 pass criterion therefore includes the end of the audio.
4. **Control host stops answering `snapshot-v2` after the first commit** (seen on 2026-12-03 between 10:04Z and 10:19Z on `freeze-bounce`, `origin/master` and `4e7d1a6f7`). Every `snapshot-v2` after one `track.create` failed with deadline-exceeded or unavailable until a page reload, while `capabilities-v2` and `host status` kept answering. It did not reproduce on 15:46Z to 16:07Z, including with 16 busy loops added (load average 23), network emulated offline, and a full run at load 28 to 46. The pattern (permanent until reload, any later commit triggers it again) fits a reload operation that never settles in `useLocalTimelineMediaRecovery.ts` `reloadLocalTimeline` (the `reloadTail` chain: one stuck operation blocks every later `ensureMountedLocalMedia` called by `attached-host-controller.ts:488-505`), but I could not catch it in the failing state, so the root cause is unconfirmed and no fix branch exists.
