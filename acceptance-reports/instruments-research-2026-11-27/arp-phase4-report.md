# Arpeggiator Phase 4 report

Manual reference: https://www.ableton.com/en/manual/live-midi-effect-reference/

## Rates

Implemented synced straight, dotted, and triplet values for each denominator 1, 2, 4, 8, 16, 32, and 64, plus Free milliseconds. This covers the requested 1/1 through 1/64 range uniformly; the manual describes sync versus milliseconds but does not enumerate a rate list. Straight values are `1/1`, `1/2`, `1/4`, `1/8`, `1/16`, `1/32`, `1/64`; suffix `d` multiplies beat duration by 1.5 and `t` by 2/3.

## Style order

Orders below are the implemented one-cycle note indices. The Live 12 manual text says only that most styles are common patterns and points to its illustration; it does not describe the detailed index order. These derived patterns are intentionally listed for the owner to check by ear against Live 12.

| Style | Order derivation |
| --- | --- |
| Up | Ascending |
| Down | Descending |
| UpDown | Ascending, then descending without repeating the top endpoint |
| DownUp | Descending, then ascending without repeating the bottom endpoint |
| Up & Down | Ascending then descending, endpoints repeated |
| Down & Up | Descending then ascending, endpoints repeated |
| Converge | Alternates lowest, highest, next-lowest, next-highest |
| Diverge | Starts at the center and alternates outward |
| Con & Diverge | Converge order (the style illustration distinction is ambiguous in the manual text) |
| Pinky Up | Ascending from the second-lowest, then lowest |
| Pinky UpDown | Pinky Up then descend |
| Thumb Up | Lowest then descend |
| Thumb UpDown | Thumb Up then ascend |
| Play Order | Input order (clip notes use note-start order) |
| Chord Trigger | Repeats the chord as a block |
| Random | Deterministic pseudo-random selection per step |
| Random Other | Seeded permutation, no repeated pitch within the cycle |
| Random Once | One seeded permutation repeated |

`Con & Diverge`, the endpoint convention for several variants, and the exact Pinky/Thumb pattern period remain uncertain from manual text and need owner listening review.

## Migration and implementation gaps

Arpeggiator persisted params are version 2. The v1 migration maps old `octaves: N` to `distance: 12`, `steps: N - 1`, maps stored `random` to `random-once`, preserves Gate/Hold, and fills new controls with defaults. New defaults keep Hold off. Pattern/parameter UI, position-based rate stepping, Gate up to 200%, offset, repeats, velocity decay, and a shared factory for live/audition wiring are present.

The full arpeggiator contract still has known follow-up work: complete manual-verified pattern parity, the complete parameter schema/input normalization audit for every consumer, retrigger parity across live/clip boundaries, and end-to-end same-pitch overlap acceptance per instrument. B6 swing and scale/root awareness remain out of scope.

## Same-pitch overlap evidence

- Synth: native portable core note-on/off ownership is per note ID, so a repeated same pitch with separate IDs can overlap; release is per ID.
- Sampler: native core has a configurable same-pitch retrigger path. Default Sampler params enable retrigger and apply a short termination fade to the prior same-pitch voice, rather than sustaining both voices.
- Drum Rack: the compiler sets same-pitch retrigger on, so a pad hit fades its prior same-pitch voice; choke groups also release matching pad voices. Pads default to Trigger envelope and ignore note-off. A Gate-mode pad receives note-off through the live handle release path. A dedicated live-vs-clip pad waveform acceptance run was not performed.
- Granular: the native core tracks active granular note IDs separately; note-off removes only that ID, while its grain pool is shared and bounded. A dedicated same-pitch envelope overlap render was not performed.

These conclusions come from code-path inspection, not a rendered audio measurement. No core changes were made.

## Verification artifacts

- Arpeggiator panel screenshot: `acceptance-reports/instruments-research-2026-11-27/arp-panel/default.png`
- Focused golden tests exercise all styles at 3, 4, and 5 notes, synced rate intervals across 60-200 BPM within one frame, Free timing, octave migration, repeats, and velocity decay.
