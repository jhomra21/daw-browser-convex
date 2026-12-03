# Packaged Track Freeze campaign: notes

Companion to `report.md` and `results.json` (written by `tools/acceptance/track-freeze-packaged.ts`).

## Outcome

Steps 1 to 5 pass. Step 6 (tempo change in the browser) is blocked by a product bug: the first Play at a project tempo different from the frozen tempo shows "Playback unavailable: Prepared Stretch artifact repository is disposed." and nothing plays, not even the live synth track. No start delay can be reported for the stretched case.

## Build under test

- Worktree `freeze-desktop`, head `4e7d1a6f7`. Package: `apps/desktop/out/@daw-browser-desktop-darwin-arm64`, app.asar 7,332,026 bytes, `daw-audio-host-macos` 1,419,160 bytes (hashes in `results.json`).
- Steps and timings on this machine (M-series, 12 CPUs): `bun install` 0 s (nothing to change); wasm `build-wasm.sh` 10 s; native host, scanner, worker and `bun run package` together 29 s; control CLI build (`packages/control-cli`, `bun run build`) 1 s; browser build `bun run build` 6 s (3 s on the rebuild). Repackaging after the env fix took 6 s.
- Full harness run: 152 s (desktop phase about 17 s, browser phase about 125 s).
- The worktree has no `.env`, so the first package crashed at renderer start (`VITE_CONVEX_URL` is parsed by `src/lib/convex.ts` with `z.string().min(1)`). Both bundles were rebuilt with `VITE_CONVEX_URL=https://freeze-campaign.invalid`; no secrets were copied. Local projects do not touch Convex.

## Method and deviations

- Trust, catalog scan and insertion of ValhallaSupermassive go through the product UI exactly as in `ae-08-live-graph.ts` (trust checkbox, "Catalog scan" row, effects browser entry). No gate was bypassed. The plug-in reports `supportsState: false`, so it is recreated from defaults plus the persisted parameter overrides (Mix 0.8, Feedback 0.85, Density 0.7, set through `external-plugin.parameters.set`). The default Modulation settings were left as they are.
- Freeze runs through the real Cmd+Option+Shift+F key event (CDP `Input.dispatchKeyEvent`) on the selected track. The record is read from the project's IndexedDB `track-freeze` entity.
- Backup: File > Export .dawproject is a native Electron menu item with a native save panel, which CDP cannot drive. The harness imports the packaged renderer's `project-archive-*.js` chunk and calls the product's `exportDawProjectArchive(projectId)`, the function the menu command calls. The archive manifest contains the `track-freeze` entity, the freeze asset (`sourceKind: "freeze"`) and the `external-plugin` entity.
- Restore: a plain Chromium for Testing (headless, `dist/client` served by `Bun.serve` on 127.0.0.1) creates a local project, then the archive is set on the product's hidden `.dawproject` file input (File > Import). The browser output is recorded with an AudioWorklet tap on `AudioDestinationNode` connections.
- The null test of step 4 compares the first 12 s (the frozen segment). The export range runs 4 s further, where the live render keeps ringing and the frozen one is silent (frozen tails stop at the end of the segment, as in Live).

## Step 4 numbers

- Export A (live, 16 s): peak 0.94719, RMS 0.10091, tail after 4 s audible (RMS 0.0431).
- Export B (frozen), first 12 s: peak 0.94719, RMS 0.11642, null residual against A: peak 0, RMS -999 dB (bit-identical). Valhalla modulation is therefore deterministic across the live and the frozen render here, and the modulation-at-zero rerun was not needed.
- After 12 s: A has RMS 0.00807 (peak 0.0523); B is exactly 0. This proves B reads the frozen file and not the live plug-in.
- Freeze took 1.7 s for a 12 s segment (one segment, 48 kHz stereo, `renderedBpm` 120). `vst3[]` holds the plug-in's class ID `565354734D617376616C68616C6C6173` and bundle fingerprint `0db70288522e217dd5a3c3690e3d9da2416a0019aa2def7e956e938af35a0a16`.

## Step 5 numbers (browser)

- The restored project shows no "Desktop only" and the badge "Frozen · 120 BPM".
- Mix at the frozen tempo: peak 0.899, RMS 0.107, audible for 12.04 s. Start delay from the Space key to the first audible block: 102.6 ms (tap blocks are 2.7 ms, the message hop adds jitter).
- Lead soloed: peak 0.7638, RMS 0.0888. Against the freeze asset read from the archive (both aligned at the first sample above 1e-3), least-squares gain 1.25 (the track plays at 0.8) and a residual of -152 dB (peak 3.4e-8), i.e. the browser plays the frozen file exactly.

## Bug: Play at a tempo other than the frozen tempo fails in the browser

Steps 6a to 6d each end with the same dialog read three seconds after Space (screenshots `06-...png`, `07-...png`) and a silent tap (peak 0):

- 6a: play at 120 BPM, stop, set 108 BPM, play.
- 6b: fresh restored session, set 108 BPM, play.
- 6c: fresh restored session, reload the page, set 108 BPM, play.
- 6d: fresh restored session, set 132 BPM, play.

Not root-caused. Where to look: the message comes from `packages/audio-engine/src/prepared-stretch-store.ts` (`ensureRepositoryOpen`, `closed` is set by `cleanupSession(..., true)`). `createPortableBrowserPlaybackController` (`src/lib/portable-browser-playback-controller.ts`) creates one repository per controller, and `dispose()` in `src/lib/portable-playback-session.ts` disposes it. I did not check whether warped, unfrozen audio clips fail the same way, so I cannot say whether this is specific to frozen audio.
