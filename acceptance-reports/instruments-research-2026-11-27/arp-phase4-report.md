# Arpeggiator Phase 4 report

Manual reference: https://www.ableton.com/en/live-manual/12/live-midi-effect-reference/
Style indices are decoded from the Live 11/12 Arpeggiator style illustrations reproduced at https://liveaspects.com/how-to-use-abletons-arpeggiator/ (one cycle, held notes sorted low to high).

## Rates

Implemented synced straight, dotted, and triplet values for each denominator 1, 2, 4, 8, 16, 32, and 64, plus Free milliseconds. This covers the requested 1/1 through 1/64 range uniformly; the manual describes sync versus milliseconds but does not enumerate a rate list. Straight values are `1/1`, `1/2`, `1/4`, `1/8`, `1/16`, `1/32`, `1/64`; suffix `d` multiplies beat duration by 1.5 and `t` by 2/3.

## Style order

Orders below are the decoded one-cycle note indices. Converge alternates lowest/highest inward, Diverge is that order reversed, Con & Diverge appends the reversed order without its endpoints, Pinky repeats the highest after each lower note, and Thumb repeats the lowest before each higher note. UpDown and DownUp omit the turnaround endpoint; Up & Down and Down & Up repeat both endpoints.

| Style | Order derivation |
| --- | --- |
| Up | Ascending |
| Down | Descending |
| UpDown | Ascending, then descending without repeating the top endpoint |
| DownUp | Descending, then ascending without repeating the bottom endpoint |
| Up & Down | Ascending then descending, endpoints repeated |
| Down & Up | Descending then ascending, endpoints repeated |
| Converge | Alternate lowest, highest inward |
| Diverge | Converge reversed |
| Con & Diverge | Converge, then reversed Converge without first/last |
| Pinky Up | Each note from lowest to second-highest, then highest |
| Pinky UpDown | Pinky Up, then indices n-3 down through 1, each followed by highest |
| Thumb Up | Lowest before each other note ascending |
| Thumb UpDown | Thumb Up, then indices n-2 down through 2, each preceded by lowest |
| Play Order | Input order (clip notes use note-start order) |
| Chord Trigger | Repeats the chord as a block |
| Random | Deterministic pseudo-random selection per step |
| Random Other | Seeded permutation, no repeated pitch within the cycle |
| Random Once | One seeded permutation repeated |

For a one-note input each style emits index `[0]`; for two notes the general rules produce finite cycles, with Pinky/Thumb down tails empty where their specified ranges are empty. Exact style fixtures for 3, 4, and 5 held notes are executable goldens in `packages/shared/src/midi-arpeggiator.test.ts`.

## Migration and implementation gaps

Arpeggiator persisted params are version 2. The v1 migration maps old `octaves: N` to `distance: 12`, `steps: N - 1`, maps stored `random` to `random-once`, preserves Gate/Hold, and fills new controls with defaults. New defaults keep Hold off. Pattern/parameter UI, position-based rate stepping, Gate up to 200%, offset, repeats, velocity decay, and a shared factory for live/audition wiring are present.

The implementation now has exact pattern goldens, v1 compatibility coverage, and rendered same-pitch overlap evidence. Remaining limits: the report does not exhaustively audit every consumer's input normalization; subjective click audibility still requires listening. B6 swing and scale/root awareness remain out of scope.

## Same-pitch overlap evidence

Repeated same-pitch note-ons with distinct IDs were rendered through the production wasm at 48 kHz. Measurements below show the maximum absolute output sample in the first 10% of each 125 ms step, normalized to the fourth step's steady-state maximum. The separate “max step” field is the largest adjacent-sample difference in that same window.

| Instrument | Gate | Onset/steady peaks | Max adjacent-sample step |
| --- | ---: | --- | --- |
| Synth | 50% | 1.000, 1.000, 1.000, 1.000 | 0.7144 each |
| Synth | 100% | 1.000, 1.000, 1.000, 1.000 | 0.7144 each |
| Synth | 200% | 0.919, 1.012, 1.000, 1.000 | 0.7144, 0.7236, 0.7236, 0.7236 |
| Sampler | 50% | 1.000, 1.000, 1.000, 1.000 | 0.0288 each |
| Sampler | 100% | 0.873, 1.000, 1.000, 1.000 | 0.0288, 0.0332, 0.0332, 0.0332 |
| Sampler | 200% | 0.873, 1.000, 1.000, 1.000 | 0.0288, 0.0332, 0.0332, 0.0332 |
| Drum Rack Gate pad | 50% | 1.000, 1.000, 1.000, 1.000 | 0.0288 each |
| Drum Rack Gate pad | 100% | 0.584, 1.000, 1.000, 1.000 | 0.0288, 0.0521, 0.0521, 0.0521 |
| Drum Rack Gate pad | 200% | 0.584, 1.000, 1.000, 1.000 | 0.0288, 0.0521, 0.0521, 0.0521 |

Synth sustains overlap at Gate 200%; Sampler and Drum Rack use same-pitch retrigger/fade behavior, rather than stacking sustained voices. The later onset peaks at 100% and 200% reflect that fade/retrigger interaction. This renderer does not prove the subjective absence of clicks; it records the measured discontinuity metric. No core changes were made.

For a Gate-mode Drum Rack pad at 120 BPM and quarter-note steps, the live and clip arpeggiator calculations both emitted 0.1-beat notes at Gate 10% and 1-beat notes at Gate 100%. Rendering both schedules through the production wasm yielded identical audio at both settings (maximum sample difference 0).

## Verification artifacts

- Arpeggiator panel screenshot: `acceptance-reports/instruments-research-2026-11-27/arp-panel/default.png`
- Focused golden tests exercise all styles at 3, 4, and 5 notes, synced rate intervals across 60-200 BPM within one frame, Free timing, octave migration, repeats, and velocity decay.
