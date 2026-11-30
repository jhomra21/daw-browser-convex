# Arpeggiator Phase 4 failure list

Write these failures down before changing code or adding tests:

- Arp style selection cannot represent the Live 12 style set; `random` currently repeats one deterministic shuffle.
- The synced rate set omits triplet/dotted values, 1/1, 1/2, 1/64, and Free milliseconds.
- Octaves cannot express arbitrary transposition distance or pattern rotation; old octave settings need exact note-list equivalence.
- Gate stops at 100%, and there is no test for same-pitch overlap across portable and native instrument schedules.
- Retrigger, bounded repeats, and velocity decay are not represented in step generation.
- Audition notes instantiate a second live arp controller rather than sharing the main factory.
- Live Drum Rack gate handling may leave a Gate-mode pad sounding after an arp gate release.
- Existing arp parameter storage is not versioned for these shape changes.
