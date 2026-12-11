# Meter clip replay and Track 5 LED (live site, agent-browser default profile)

The "Track 5" project from the previous worker is gone: the default profile's IndexedDB (`daw-browser-projects`, `daw-browser-project-`) has 0 projects and the dashboard lists "No local projects yet." I rebuilt an equivalent local project on https://daw-browser-convex.jhonra121.workers.dev: Track 2 = instrument track with a MIDI clip holding 2 notes and no instrument device ("No devices on this track"), Tracks 3 and 4 = two 808 loops that start together about 1.4 s after the play position, Tracks 1, 5, 6 as above or empty.

Meter DOM sampled every 100 ms during Play (bar heights are the RMS fill, the LED is data-clipped):
- Track 2 (MIDI, no instrument): fill 0% in every sample, LED never lit. Not audible: with no instrument device the track makes no sound.
- Master LED lights at the sample where Tracks 3 and 4 both sound (~1.4 s): fills 59-83%.
  - Track 3 soloed alone: Master 59%, no clip. Track 4 soloed alone: Master 36%, no clip. Both: Master LED lights, so it is a genuine summed sample peak >= 1.0. The master is not capped.
- No track row (3 or 4) ever clipped.
- Reset click on a latched Master LED, then adding a track (stopped and playing): stayed off on the live (pre-fix) build. A stop or pause already clears the replay frame, so the re-latch needs a clipped latest frame plus a re-subscribe while playing; I could not trigger that sidebar re-subscribe from the UI. The replay is covered by unit tests: portable-playback-meters.test.ts, native-playback-controller.test.ts, metering-runtime.test.ts.

I could not reproduce a Track 5 LED lit with a fill of 0. Hypotheses I could not test without the lost project: the LED was a Master LED seen next to Track 5, or a replayed clipped frame (now fixed).

Piano roll double-click (agent-browser dblclick, raw mouse down/up twice, and CDP Input.dispatchMouseEvent clickCount 1 then 2): on an empty cell the first press adds a note (2 to 3 notes) and the double-click does not delete it again; on an existing note a double-click does not delete it (count unchanged), although a dblclick event with detail 2 reaches the note and MidiClipEditor.tsx:683 calls deleteNote. So "adds then deletes" is not reproduced; the note delete on double-click that Ableton has is not working here. Not fixed in this PR.
