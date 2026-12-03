# Native VST3 architecture

**Last updated: 2026-12-03**

VST3 runs only in the Electron desktop app. Browser and cloud targets never load native plugin binaries.

In a browser session, a track with an enabled VST3 effect insert or a VST3 instrument is disabled for that view only: the playback compile leaves it out, together with any track that outputs into it and any sidechain route that touches it, and its header reads "Desktop only". Nothing is written to the project, so a desktop collaborator hears the track normally. Browser export already refuses a project with a live VST3. A **frozen** VST3 track is the exception: it plays its freeze file as plain audio, so it is not disabled, not marked "Desktop only", and does not silence the tracks that output into it (see [Freeze](#freeze)).

## Trust model

A VST3 plugin is third-party native code running with the desktop user's authority. The worker process model helps the app survive plugin crashes and keeps plugin UI and DSP out of the Electron renderer. It does not make an untrusted plugin safe.

Only load plugins you trust.

Before the app launches a plugin, it checks the current bundle again. A catalog entry by itself is not permission to execute a changed binary.

## Discovery

On macOS, the catalog starts with the standard VST3 locations:

```text
/Library/Audio/Plug-Ins/VST3
~/Library/Audio/Plug-Ins/VST3
```

Configured roots are converted to canonical absolute paths. Discovery walks those roots for `.vst3` bundles.

The first native scan requires the product trust acknowledgement. The renderer stores that acknowledgement separately from the plugin catalog. After a trusted scan succeeds, the catalog records `hasTrustedScan` so startup can revalidate known entries without asking for consent on every launch.

Revalidation still checks the current files. A missing, moved, changed, quarantined, unsigned, or incompatible plugin can become unavailable even if it worked before.

## Launch checks

A plugin must pass these checks before scanner or worker launch:

- the canonical bundle path is inside an allowed VST3 root
- the bundle executable exists where the bundle declares it
- the executable does not have `com.apple.quarantine`
- strict `codesign --verify` succeeds
- the executable contains `arm64`
- the scanner returns a protocol-compatible VST3 class
- bundle and executable fingerprints match the catalog record
- the packaged scanner, worker, audio host, and release manifest are present

The native code repeats launch checks near the process boundary instead of trusting renderer state.

## Process layout

```text
Electron renderer
      |
Electron main and preload
      |
native audio host
  |        |         |
scanner  playback   editor
         workers    workers
```

Playback workers run plugin DSP. Editor workers own native plugin windows. Electron receives typed status and interaction messages instead of embedding the plugin's native view in the renderer.

The two worker lifecycles are separate. Closing an editor does not tear down playback, and a playback worker crash does not give the renderer direct ownership of plugin DSP.

## Public operations

Desktop runtime reads:

```text
host.vst.instances
host.vst.parameters
```

Project-control write, only when local capabilities advertise it:

```text
external-plugin.parameters.set
```

The runtime reads describe the attached native host. Parameter writes use project control because the parameter value belongs to durable project state.

Other desktop runtime IDs are:

```text
host.status
host.import.audio
host.export.run
host.export.status
host.export.cancel
transport.status
transport.play
transport.pause
transport.stop
transport.seek
diagnostics.snapshot
```

Public control does not currently expose arbitrary plugin insertion, removal, scanner control, worker process control, raw native commands, or arbitrary editor-window control.

## Attachment

The attach path works in this order:

1. Resolve the persisted plugin identity against the current trusted catalog.
2. Recheck the bundle and executable.
3. Run worker preflight against the packaged artifact and protocol metadata.
4. Check class ID, bus layout, parameter manifest, state revision, and transport limits.
5. Start the worker.
6. Apply initial state and parameters when required.
7. Publish the graph revision only after the native transaction is ready.

If scanner, fingerprint, manifest, bus, protocol, or worker checks fail, the attachment stays unavailable. The app does not fall back to an unchecked launch path.

The attachment payload has strict size and count limits. The native decoder also accepts the current parameter-ID extension emitted by the TypeScript serializer. That compatibility fix was required for the real packaged VST campaign.

## Live graph edits

Edits to a playing or paused project do not stop, restart or rebuild the native session. The renderer compiles each edit into a new graph revision. The host prepares it off the audio thread and publishes it at a render-block boundary. The host process, the device session, retained voices and effect tails, and running plug-in workers all stay. Deleted objects fade out over about 5 ms and then stop contributing.

- **Attachment.** Inserting a plug-in while playing starts its worker. The plug-in shows **Starting…** and joins at a scheduled seam once it is validated, its state is restored, and it is ready. The rest of the mix keeps playing meanwhile, and no other worker restarts. Removing a plug-in retires its instance silently.
- **Latency.** The output latency equals the largest compensated path latency, and every path is compensated to it. The host reports a plug-in's latency plus one transport block. An edit that raises the maximum moves every compensated path once, under a short fade out and back in, at one seam. An edit that lowers it keeps the old latency until the transport stops. Monitored or armed tracks are not compensated. The product maximum is 65,536 frames.
- **Editor.** The editor runs in its own supervisor. Opening it publishes no graph, and edits made while it is open publish in place without closing it.
- **Faults.** A plug-in that fails during playback is muted on its own. Unrelated audio keeps sounding, and nothing restarts or falls back to an unchecked path.

These lifecycle events still rebuild or restart a session. Each one runs on its own path, not as part of an edit:

- the first Play, which configures the device and starts the session
- an output device change, which rebuilds the session once and resumes where it was
- a project switch or reload
- host loss, which the supervisor recovers on the next Play
- a worker crash, recovered as described in [Worker loss and recovery](#worker-loss-and-recovery)
- explicit Stop, app shutdown, and an audio lifecycle suspend

The [final packaged AE-08 certification](../acceptance-reports/pr62-cleanup/AE08-FINAL-CERT.md) measured this on the AE-08 test plug-in: 663 judged edits across 84 launches, with no edit-caused worker restart and no host stop or start.
## Parameters

`host.vst.parameters` reports the parameters the native worker exposes for an attached instance.

Project-control writes use normalized values through `external-plugin.parameters.set`. The action must use processor and target IDs from the latest project snapshot.

A manual parameter edit can override scheduled automation for the same parameter during playback. The native host tracks those overrides and keeps the manual value in control until the override is cleared. Source and coordinator tests support clearing that override and resuming scheduled automation from the current playhead while transport remains running. Fresh packaged real-VST feedback/resumption evidence is still required before treating that live path as runtime-certified.

## State and persistence

Opaque plugin state is accepted only when it is at most 512 KiB and its SHA-256 digest matches the bytes.

For plugins that support state capture, the project can persist the captured state and use it for rebuild, editor teardown, export, and cold restart. A stateful attach or export fails if required state is missing or invalid.

Plugins that report no state support are recreated from defaults plus persisted parameter values.

Shared local state artifacts are reference-aware. Deleting one processor does not delete an artifact still used by another processor. Recovery may reuse an existing artifact only when the stored metadata and bytes match exactly.

## Editor lifecycle

A plugin that reports `supportsEditor` can create a native editor session.

The editor path:

1. starts a separate native supervisor
2. resolves and preflights the plugin again
3. applies state when needed
4. commits the native transaction
5. waits for the worker-ready message
6. opens the native editor window

Supported editor commands are open, close, focus, resize, and status. Parameter and editor events return through typed notifications.

The app captures editor state before teardown when the plugin and flow require it. Host loss and app shutdown tear down the editor session. Late callbacks from an older generation are ignored.

Plugins without editor support can still run for playback and export.

## Worker loss and recovery

A worker crash marks that worker as failed and cleans up its process group. The supervisor may rebuild from the previously validated startup request and state.

The native audio callback gives up on a worker that has delivered no block for a quarter second of audio (`sample_rate / 4` frames, half a second before its first block). Late blocks play as silence until then, whatever the block size. A block that completes more than one block after it was due still counts as progress and frees its slot, but is not played. The supervisor then terminates the worker.

The native supervisor allows at most three worker restarts. Recovery still runs the normal manifest, fingerprint, protocol, and state checks. A restart is not a trust bypass.

If graph preparation, publication, or safe stop fails, the graph revision can be rolled back or retired instead of publishing half-applied native state.

The packaged acceptance campaign killed the isolated Valhalla playback worker on purpose, then verified that the next Play action rebuilt the worker and returned playback to `playing`.

## Cold restart

On desktop restart, the app discovers and revalidates the standard VST3 catalog before it resolves persisted attachments.

A stale catalog entry can be rescanned and repaired when the current files still satisfy the trust checks. The app does not silently run the old catalog record.

The certified Valhalla campaign verified that attachment, parameter state, playback readiness, and editor access survived a cold restart.

## Export

Native export resolves and preflights attachments again. It does not trust the currently running graph as proof that an export worker may start.

Stateful plugins need valid captured state. Stateless plugins use defaults plus persisted parameters.

The export path waits for the render result before plugin teardown. Offline workers do not initialize unused AppKit editor state.

Native Phase A mixdown projects enabled VST3, track mixer, and built-in processor automation into the scheduled representations consumed by the native workers. Hold and linear interpolation are preserved, custom export ranges are rebased to offline frame zero, and the planner checks each worker's frame and callback-event limits before rendering. Unsupported automation targets are rejected instead of being silently omitted.

The packaged merge campaign independently verified a one-second stereo 48 kHz 16-bit PCM VST export without automation. A later exact-head packaged campaign rendered a five-second stereo 48 kHz float WAV with real ValhallaSupermassive plus VST3, track volume, master volume, and built-in Utility automation. The automated and disabled-automation renders differed in 479,998 of 480,000 samples, with a difference RMS of 0.097734.

### Freeze

Freeze Track on desktop renders a track with VST3 plug-ins through this same native offline path, one clip group at a time. Each render attaches only the frozen track's plug-ins and drops the plug-in latency, so the file starts on the clip. The tail runs at most 10 s past the clip. VST3 automation is baked.

The freeze record keeps each plug-in's class, bundle fingerprint and captured state hash, and the freeze fingerprint covers them. The freeze is refused with the host's own reason when the host rejects a plug-in before it renders (stale or untrusted, failed preflight), when state capture fails, or while a VST3 automation lane is held by hand. A worker failure after rendering began, or a cancel, writes no asset and does not stop the next freeze in the queue. Faked-host evidence is in `acceptance-reports/track-freeze-desktop/`; there is no packaged run of Freeze yet.

A browser session plays a frozen VST3 track from its freeze file: the playback compile substitutes the file for the track's plug-ins before it decides which tracks to disable. A browser still cannot freeze a VST3 track (the command is refused with "Tracks with VST3 plug-ins can only be frozen in the desktop app.") and cannot play one that is not frozen. Freeze renders a one-track mixdown, not a stem, so it does not change the stem-export limit below. User-facing behaviour is in [track-freeze.md](track-freeze.md).

## Packaged acceptance

ValhallaSupermassive 5.0.0 arm64 was the real installed plugin used for the merge gate.

The campaign verified:

- standard-directory discovery
- trust-gated scanning
- attachment and all 19 reported parameters
- native editor open and close
- manual Mix changes with public MCP verification
- playback, pause, and stop
- manual automation override and stopped-transport re-enable
- one-second WAV export with nonzero audio
- playback worker loss and recovery
- renderer reload and crash recovery
- cold restart with plugin and parameter state preserved
- stale catalog repair followed by playback and export

See the [runtime acceptance report](../acceptance-reports/control-platform-runtime-2026-08-20.md) for the full evidence trail.

That 2026-08-20 packaged campaign certified re-enable only with stopped transport and certified a VST export without automation. A later exact-head packaged campaign certified mixed native automated export, but its live engine remained uninitialized, so live-running real-VST re-enable remains unproven.

## Current limits

- VST3 runs only in the macOS desktop app.
- The packaged native artifacts and release manifest must be present.
- First native execution requires trust acknowledgement.
- Every launch rechecks the current plugin files.
- Device availability, bus layout, editor support, state support, plugin behavior, or architecture can make an instance unavailable.
- Public control does not expose arbitrary plugin insertion, removal, editor control, or worker control.
- Native Phase A mixdown has packaged real-VST evidence for VST3, track mixer, and built-in processor automation; unsupported targets fail closed.
- Live-running real-VST re-enable has source/test support but remains pending packaged runtime certification.
- Live graph edits are certified on the AE-08 test plug-in. Real third-party plug-ins join and retire through the same path, but each plug-in's own startup time and latency reports decide how long **Starting…** lasts.
- Native stem export with VST3 remains outside the current native offline mixdown path. Freeze does not lift this: it uses the mixdown path with one track.
- VST worker processes do not sandbox malicious plugin code.
