# Ruling: tests removed with the browser gain-reduction meter plumbing (launch-fixes-3)

Date: 2026-12-09. Branch `launch-fixes-3`. Commits 8a95a378c `refactor(audio-engine): drop the browser-only gain-reduction meter plumbing` and c8b31d401 `test(audio-engine): cover publication failure and retirement paths with real injected failures`.

## Why the tests go
The Compressor, Gate and Limiter now read gain reduction from the device tap (the core measures it for the selected device chain, in the browser worklet and in the Mac host alike). 8a95a378c removed what only the old browser path used: the worklets' meter messages, the chain-instance meter listeners, the mixer and master `subscribe*Meter` methods and the `gainReductionMeter` registry trait. The tests of that path test code that no longer exists, so they go with it:

- `packages/audio-engine/src/effects/compressor-chain-state.test.ts`: "binds listeners registered before async construction and keeps them across replacement"
- `packages/audio-engine/src/effects/compressor-worklet.test.ts`: "rejects malformed and non-finite meter frames", "accepts valid meter frames"
- `packages/audio-engine/src/live-mixer-runtime.test.ts` and `packages/audio-engine/src/master-fx-runtime.test.ts`: "rebinds the meter after the one-instance recovery fast path", "a meter subscribed before the chain installs receives frames from the installed gate"

Some publication-failure and retirement tests used a throwing meter listener as their only way to inject a failure. With the listener gone, c8b31d401 rewrote them to inject real failures (a throwing node connection, a throwing port close) and keep the same recovery under test. Their old names are lost and their replacements are new tests in the same files:

- `live-mixer-runtime.test.ts` and `master-fx-runtime.test.ts`: "fault bypass preserves a failed publication mark for an equal retry", "preserves a later meter publication failure across a pending reconnect", "retries retirement after a meter reset throw and closes the port exactly once" → "a fault bypass after a failed reconnect keeps the publication retryable for an equal request", "a reconnect that throws before draining keeps the retired gate, and the retry closes its port exactly once", "a failed reconnect leaves a later single-instance edit applied and the chain wired"
- `packages/audio-engine/src/effects/static-worklet-chain.test.ts`: "closes a retired gate even when a meter-reset listener throws" (rewritten with a port that cannot close)
- `packages/audio-engine/src/effects/utility-gate-worklet.test.ts`: "meter cadence is bounded, non-finite input faults, reset is deterministic, and stereo stays isolated" (the meter cadence part went with the meter messages)

The exact manifest is the identity diff the paired rebase measures; every entry must be one of the tests above. If the tool reports a lost test that is not listed here, the removal stops for a new ruling.

## Checks
- No removed test is a killer: none of these names appears in any arm's `expect.fails` or any gate's `judge.fails` in `tools/certification/expectations.json`.
- No test file is deleted.
- The procedure follows the batch 14/18 precedent (`acceptance-reports/untangle-2/RULING-B18-TEST-REMOVAL.md`): a temporary commit restores the removed plumbing and tests, the branch is blessed with them present, then a commit removes them again and `--rebase … --revert … --allow-removal` records exactly these losses.

## Amendment (same day): what the restore can include
The paired rebase's revert overlay replaces imported modules only. `utility-gate-worklet.test.ts` reads `public/audio-worklets/daw-gate-processor-v1.js` from disk, so a restored worklet never reaches it and the revert run cannot reproduce a bless made with it. The restore therefore leaves out the three `public/audio-worklets/*-processor-v1.js` files and `utility-gate-worklet.test.ts`. The meter-cadence test of that file is not part of this removal: it went with the worklet meter messages in 8a95a378c, and the file's count does not drop (10 → 10), so no gate refuses it. The manifest lists only the tests the restore brings back.
