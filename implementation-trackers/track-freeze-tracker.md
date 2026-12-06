# Track Freeze tracker

Behaviour: [docs/track-freeze.md](../docs/track-freeze.md). Design and decisions: `/Users/juan/.daw-packaged-session/freeze-plan.md` (research plan, 13 PRs). Evidence lives under `acceptance-reports/`; the paths below are relative to it.

## Stack

The stack runs master <- model <- local <- convex <- cloud-upload <- playback <- clip-edits <- render <- control <- desktop <- status <- flatten <- bounce <- delete-undo <- docs <- fixes <- packaged-evidence. Bounce (#168) is based on flatten, flatten (#166) on status and status (#170) on desktop.

| PR | Branch | Delivered | Evidence |
|---|---|---|---|
| [#156](https://github.com/jhomra21/daw-browser-convex/pull/156) | freeze-model | Data model (`TrackFreeze`, segments, windows), `applyTrackFreezes` substitution, derived clips and tails, tempo rule, fingerprints in `control-core`, eligibility, render grouping, frozen-edit classifier. Pure code, no I/O. | Unit tests only |
| [#158](https://github.com/jhomra21/daw-browser-convex/pull/158) | freeze-local | Local record (`track-freeze` entity), freeze asset kind, undo entries, backup and restore, local edit guards, asset delete guard. | `track-freeze-local/` (`store-and-guards`, `history-and-backup`) |
| [#159](https://github.com/jhomra21/daw-browser-convex/pull/159) | freeze-convex | `trackFreezes` table, guards in the Convex clip, device, automation and track writers, project cascade, asset reference check. | Convex integration tests (`convex/trackFreeze*.integration.test.ts`); outbox dead letter: `api/shared-outbox-track-freeze.integration.test.ts` |
| [#160](https://github.com/jhomra21/daw-browser-convex/pull/160) | freeze-cloud-upload | Cloud lifecycle (`begin`, `commit`, `cancel`) with a 15-minute lease, resumable upload of freeze assets, server-side fingerprint compare. | `track-freeze-cloud-upload/cloud-upload.json` |
| [#161](https://github.com/jhomra21/daw-browser-convex/pull/161) | freeze-playback | Frozen playback in the browser and desktop compile, tempo stretch, frozen track UI; frozen VST3 tracks play in a browser session. | `track-freeze-playback/track-freeze-playback.json` |
| [#162](https://github.com/jhomra21/daw-browser-convex/pull/162) | freeze-clip-edits | Clip edits on frozen tracks from the UI: windows carried by split, duplicate and paste, refusals with one wording. | `track-freeze-clip-edits/` (JSON and screenshots) |
| [#163](https://github.com/jhomra21/daw-browser-convex/pull/163) | freeze-render | Freeze and Unfreeze commands, browser render for local and cloud, menus, progress. | `track-freeze-render/` (`local.json`, `cloud.json`), `track-freeze-commands/` |
| [#164](https://github.com/jhomra21/daw-browser-convex/pull/164) | freeze-control | `track.freeze.set` and `track.freeze.clear`, `trackFreezes` in the V2 snapshot, cloud undo of freeze and unfreeze through project control. | `track-freeze-control/` (local, Convex and MCP transcripts) |
| [#165](https://github.com/jhomra21/daw-browser-convex/pull/165) | freeze-desktop | Desktop freeze of VST3 tracks through the native offline renderer, plug-in records in the freeze, host refusals. | `track-freeze-desktop/faked-host.json`; packaged run with a real plug-in in `track-freeze-desktop/packaged/` |
| [#170](https://github.com/jhomra21/daw-browser-convex/pull/170) | freeze-status | Stale, edited and missing status, Refreeze, tempo-quality warning, stretch pre-warm that Play joins. | `track-freeze-status/`, `track-freeze-prewarm/` |
| [#166](https://github.com/jhomra21/daw-browser-convex/pull/166) | freeze-flatten | Flatten Track for local and cloud with one undo entry, confirmation, keeps stretch on at every tempo; restores the freeze when a track delete is undone locally. | `track-freeze-flatten/` (`e2e.json`, `convex-flatten.json`, browser run, frames) |
| [#168](https://github.com/jhomra21/daw-browser-convex/pull/168) | freeze-bounce | Bounce Track in Place for local and cloud, atomic in Convex, name suffix, parity and undo. | `track-freeze-bounce/` |
| [#171](https://github.com/jhomra21/daw-browser-convex/pull/171) | freeze-delete-undo | Undoing a cloud track delete restores the freeze through project control, or the unfrozen track when the files are gone. Shared cloud test world for the Flatten and delete-undo E2E. | `track-freeze-delete-undo/e2e.json` |
| [#172](https://github.com/jhomra21/daw-browser-convex/pull/172) | freeze-docs | `docs/track-freeze.md`, `docs/native-vst3.md`, control doc fix, this tracker. Documentation only. | None |
| [#175](https://github.com/jhomra21/daw-browser-convex/pull/175) | freeze-fixes | Fixes from the packaged campaign: frozen VST3 fingerprint read, tail after a clip a slower tempo shortens, stretch read plan at the end of a file. | Unit and browser tests; packaged run |
| this PR | freeze-packaged-evidence | Packaged desktop campaign with ValhallaSupermassive: trust and scan, Freeze, null test against the live export, backup restored and played in the browser, tempo change, Bounce Track in Place and its export. All 17 steps pass. | `track-freeze-desktop/packaged/` (`report.md`, `results.json`, `NOTES.md`, screenshots) |

## Not done yet

- **Certification bless.** `Timeline.tsx` is pinned and was edited by the UI layers. The bless (`fast-cert --bless`, writing `tools/certification/rebases/track-freeze.json`) is run by the owner, not by these branches.

## Known gaps and follow-ups

| Gap | Where it shows | Note |
|---|---|---|
| Expired cloud render files | An expired lease row keeps its uploads until another `begin` on that track replaces it (`convex/trackFreezeLifecycle.integration.test.ts`). A track that is never frozen again keeps them. | Needs a scheduled cleanup. |
| Local orphan freeze files | Unfreeze keeps the files so undo works; nothing removes them later. | Needs a sweep of freeze assets that no record or history entry references. |
| Recovery restore skips fingerprints | `restoreControlTrackFreeze` checks the assets, not the locked-inputs fingerprint. The undo path does check it. | Align the two. |
| Modulated reverb | A reverb with chorus or spin modulation matches the live render in level (0.03 dB) but not per sample (null residual about -5.8 dB). | The effect is not time-invariant; no fix planned. |
| Unwarped audio lengths in seconds | MIDI and warped clips scale their length on a tempo change; unwarped audio keeps its length in seconds. A tail flattened at one tempo keeps its length. | Intended: a flattened tail is not recalculated at a new tempo. |
| Ordinary warped clips are not pre-warmed | Only frozen tracks are prepared ahead; Play at a new tempo waits about 11 s per audio minute for other warped clips. | Reuse the pre-warm for all stretched clips. |
| Warp-marker clips | Refused at freeze. | Map file offsets through the clip time map, then lift the refusal. |
| Cloud undo test | The delete-undo E2E recreates the track and clip rows itself, because cloud clip recreation goes through the shared outbox over HTTP. It runs the real restore step against Convex. | A full cloud history harness would cover the whole undo. |
