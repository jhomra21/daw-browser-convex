# Track Freeze

**Last updated: 2026-12-06**

Freeze turns a track's instrument and effects into audio, so the track plays a file instead of running its devices. It follows Ableton Live 11 and 12: Freeze, Unfreeze, Flatten (Live 11) and Bounce Track in Place (Live 12). It works the same in local and cloud projects. VST3 tracks can be frozen only in the desktop app on a local project.

For the control actions (`track.freeze.set`, `track.freeze.clear`, `trackFreezes` in the V2 snapshot) see [agent-control.md](agent-control.md). For the VST3 render path see [native-vst3.md](native-vst3.md). The delivery history and open follow-ups are in [the tracker](../implementation-trackers/track-freeze-tracker.md).

## Commands

| Command | Where | What it does |
|---|---|---|
| Freeze Track / Unfreeze Track | Edit menu, track context menu, Cmd/Ctrl+Option/Alt+Shift+F | One entry that changes its label with the track's state. |
| Refreeze Track | Track context menu, on a frozen track | Unfreeze, then freeze again, so a stale or edited freeze is current. |
| Flatten Track | Edit menu | Keeps the frozen audio as ordinary clips and removes the devices. Asks for confirmation. |
| Bounce Track in Place | Edit menu | Freeze and Flatten in one undoable step. |

A command that cannot run is disabled and the menu says why. The shortcut reports the same reason in a notice instead of doing nothing. Only owners and editors can run them in a cloud project.

## Freeze

Freeze renders the track's own sound after its instrument and effects and before the mixer. Volume, pan, mute, solo, sends, output routing, group membership, and volume and pan automation stay live and are not in the file. Device automation is baked into the file. The freeze render plays the track at pan centre, like volume 1, so a pan change never makes the file stale.

- **Render.** One-track mixdown through the export renderer: 48 kHz, stereo, 32-bit float WAV, no normalisation. The tail after the last clip runs until the sound falls below -60 dBFS for 1 s, and at most 10 s.
- **Files.** Clips that are no more than 10 s apart share one file. A track with more than 64 such groups merges its closest groups, so a freeze holds at most 64 files.
- **Real clips stay.** A frozen track keeps its real clips. Playback derives audio clips from them: one per clip, plus a tail clip after a clip that reaches the end of its rendered part. A tail is cut where the next clip starts.
- **Sidechain.** A track that is the sidechain source can be frozen; its routes stay, so the frozen audio still drives the compressor on the other track. A track that receives a sidechain is refused, because it would render without its source.
- **Progress and cancel.** Freezes run one after another through the export queue. Cancel leaves no file behind.
- **Undo.** Freeze and Unfreeze each add one history entry. Undoing a track delete brings back the freeze with the track (see Cloud projects for the one case where it cannot).

## Unfreeze

Unfreeze removes the freeze record. The real clips were never changed, so every clip edit made while frozen stays. The devices play again and effects run live. The freeze files stay in the project, so undo can put the record back.

## Refused freezes

| Refusal | Why |
|---|---|
| Not a track (group or return) | Only tracks hold clips to render. |
| No clips | Nothing to render. |
| Already frozen, or being frozen | One freeze per track at a time. |
| Receives a sidechain | The render has no source signal for it. |
| Sample files not available | A sampler or granular device would bake silence. |
| Warp markers or a source beat offset on a warped clip | The frozen file offset is converted linearly from the freeze tempo; markers bend that mapping, so a trim would read the wrong part. Refused until it is mapped. |
| Manual plug-in override active | The offline render reads stored values, not the lane you hold by hand. |
| VST3 in a browser session | A browser cannot run VST3. |
| VST3 plug-in unavailable | The desktop host gives its own reason: stale or untrusted plug-in, failed preflight, or state capture failed. |
| Cloud: another user holds the track lock, or another freeze runs | The server refuses the begin. |

## Editing a frozen track

Live lets you edit clips on a frozen track but not devices or clip settings. So do we.

| Allowed | Refused |
|---|---|
| Move, trim, delete clips; move a clip off the track | Devices, instrument, arpeggiator, device automation, sidechain targeting |
| Split, duplicate, paste copies of the track's own clips (the copy joins the original's frozen window) | Clip gain, fades, warp, MIDI notes, source |
| Rename, recolour | New, imported, recorded or foreign clips; moving a clip onto the track |
| Mixer: volume, pan, mute, solo, sends, routing, volume and pan automation | Deleting a freeze file that a freeze uses |

Every writer says it the same way: "This track is frozen. Unfreeze it to change its devices." The local store and the Convex server enforce this, not only the UI. In a cloud project a collaborator's refused edit ends as a dead letter in the outbox and is not retried.

A trim that re-sends unchanged fades is allowed; only a real fade or warp change counts as a locked edit.

**Limits of editing.** The file was rendered from the clips as they were. If you move or cut clips, time-based effects such as reverb tails and delays are not recalculated, so the result can differ from unfrozen playback. The header says "edited" and the tooltip says so. Unfreeze or Refreeze to hear the live result. Where a clip cuts the file mid-sound, the derived clip gets a 2 ms fade at that edge so it does not click.

## Tempo

Frozen audio is stretch-warped like a warped clip in Live. A frozen clip has warp on, in stretch mode, with the freeze tempo as the source tempo. At the freeze tempo warp is off and nothing is stretched.

- A tempo change does **not** make a freeze stale. The header shows "Frozen · N BPM", the tempo it was frozen at.
- Outside 0.75x to 1.33x of the freeze tempo the stretch loses quality, and the tooltip says so. Freeze again at the project tempo.
- A time-signature change has no effect.
- **Clip timing follows its timebase.** MIDI and warped clips keep their beat positions and scale their length when the project tempo changes. Unwarped audio keeps its length in seconds while its start follows its beat. Automation, the loop and locators move with the beat. A frozen file is never rewritten; its clips stretch at the project tempo relative to the recorded tempo.
- **The tail rings on at a slower tempo.** An unwarped audio clip can span its window at the freeze tempo but end before the file body at a slower one (it reads `duration x ratio` of the file). It still gets its tail: the tail clip starts at the clip's end and reads the rendered tail from the file's body end, stretched like the body, with the short seam fades. The unplayed rest of the body (`duration x (1 - ratio)` of the file) is skipped, as live notes stop at the clip end while the release and reverb ring on. A clip trimmed shorter than its window gets no tail at any tempo. The freeze render test reports the frozen export against the unfrozen one at 108 BPM without asserting a null.
- **Flatten at one tempo.** Flatten writes the clips as they play at the project tempo of that moment and keeps stretch on with the freeze tempo as the source. A tail flattened at one tempo keeps that length if you change the tempo later, so it is not sample-identical to the frozen track at the new tempo. The Flatten test reports this difference without asserting it.
- **Pre-warm.** Stretching takes about 11 s per audio minute. The app prepares the stretch of every frozen track in the background when the tempo, a freeze or a clip placement changes. If you press Play before it finishes, Play waits for it. Ordinary warped clips are not pre-warmed.

## Status

The track header shows one of these:

| Header | Meaning | Audio |
|---|---|---|
| Frozen · N BPM | The freeze is current. | Plays the file. |
| Frozen · N BPM · edited | Clips changed after the freeze. | Plays the file; effects were not recalculated. |
| Frozen · needs refreeze (stale) | An input the freeze baked changed. | Keeps playing the old file. |
| Frozen audio missing | The file cannot be read on this device. | The track is silent, and so are its real clips. |

**Stale** comes from the locked-inputs fingerprint: the instrument, arpeggiator, effects (order, bypass, parameters), device automation, the content hashes of instrument sample files, the VST3 bundle and captured state, and the render settings. It does not change with volume, pan, mute, solo, sends, tempo, time signature or clips. **Edited** comes from the clips fingerprint: clip ids, timing, offsets, gain, fades, warp and MIDI content; names and colours do not count.

Missing audio blocks Flatten and Bounce. Unfreeze stays possible when the devices are available.

## Flatten

Flatten requires a frozen track whose status is not stale and whose file is present. It then:

- replaces the clips with the audio clips the frozen track plays now, each tail as a clip of its own, with stretch on;
- removes the devices, instrument, arpeggiator, device automation, VST3 processors and the sidechain routes into the track;
- keeps the mixer, volume and pan automation and the sidechain routes the track sources;
- turns an instrument track into an audio track;
- turns the freeze files into ordinary recordings and deletes the freeze record.

It is one history entry. Undo puts back the clips, devices, automation, routes and the freeze, in cloud projects too. In a cloud project the server also refuses the flatten when a locked input changed since the freeze.

## Bounce Track in Place

Bounce renders the track as Freeze does and flattens it in one step, so the track is never stored as frozen. The track keeps its id, so sends into it, sidechain sources, group membership, and volume and pan automation keep working. The name gets " (Bounce)" once. Bouncing a track that is already frozen is a Flatten with that rename. Refusals are the same as for Freeze. In a cloud project one server edit applies the render and the flatten, so collaborators never see a frozen state. Undo restores the devices and clips; redo puts the bounced audio back without rendering again.

## Cloud projects

- **Roles.** Owners and editors freeze, unfreeze, flatten and bounce. Viewers cannot.
- **Lease.** Starting a freeze writes a "rendering" row with a 15-minute lease. While it is live, other users' device and clip edits on that track are refused; mixer edits pass. An expired lease stops blocking and the next freeze replaces it. A render that finishes after its lease expired can still commit if nobody replaced the row.
- **Commit.** The freeze is published in one edit after the server checks that the files are this project's unused freeze files and that the track's locked inputs and clips are what the render saw. Otherwise the freeze is refused and the client cancels it.
- **Upload.** The client uploads each file through the resumable upload. Freeze files are hidden from asset lists and from control asset listings, and they cannot be deleted while a freeze uses them.
- **Collaborators** see the frozen track after the commit and play the file. They cannot edit its devices.
- **No VST3.** Cloud projects hold no VST3 plug-ins (native insertion needs a local desktop project), so cloud freezes save CPU and share rendered sound for built-in devices.
- **Delete and undo.** Deleting a track deletes its freeze record; the files stay. Undo recreates the track, then sets the freeze again through project control with the clips named by their new ids and the clips fingerprint recomputed for them, so the track does not read as edited. If the files were removed meanwhile, or the devices no longer match, the server refuses and the track comes back **unfrozen**. A freeze with no audio would play silence, so we chose the unfrozen track.

## Desktop VST3 freeze and the browser

On desktop, a local project's VST3 track freezes through the native offline renderer, one clip group at a time, with the plug-in latency removed and VST3 automation baked. The freeze record keeps each plug-in's class, bundle fingerprint and state hash. Details are in [native-vst3.md](native-vst3.md#freeze).

A frozen VST3 track plays as plain audio in a browser session. The browser compile uses the freeze file and drops the track's plug-ins, so the track is not disabled and not marked "Desktop only". A browser cannot freeze a VST3 track and cannot play an unfrozen one. Unfreezing on a machine without the plug-in is allowed; the track is disabled again in the browser. Native stem export with VST3 stays outside Freeze: Freeze renders a one-track mixdown, not a stem.

## Backups and restore

A local freeze is stored as a `track-freeze` entity next to the project's other rows, and its files are assets of kind `freeze`. A backup carries both, and a restore keeps them, so a backup made on desktop plays its frozen VST3 tracks in a browser. Freeze files are not shown as project samples.

Recovery from a control action restores a freeze record when its track exists and its assets are present and unused. It does not check the fingerprints again.

## Known limits

- No packaged-app run of a real VST3 freeze exists yet; the desktop evidence uses a faked host (`acceptance-reports/track-freeze-desktop/`).
- Warp-marker clips cannot be frozen.
- Unwarped audio clip lengths remain fixed in seconds when the project tempo changes.
- A reverb with chorus or spin modulation is not time-invariant. Frozen from a clip start it matches the live render in level (RMS within 0.03 dB) but not sample for sample (null residual about -5.8 dB).
- The files of an expired cloud render are collected only when another freeze begins on that track. Local freeze files that an unfreeze leaves are not cleaned up.
- Freeze files are 32-bit float, 384 KB per second of stereo. Ten three-minute tracks are about 0.7 GB.
- Freeze and Bounce run through the export queue one at a time per project.
