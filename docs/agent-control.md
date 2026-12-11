# Agent control manual

Use this document when an agent or external program needs to read or change DAW project state. The schemas in `@daw-browser/control` decide what is valid.

The first rule is simple: trust the capabilities response, not assumptions about the UI, package names, or a previous run.

## Standard workflow

1. Discover the project with `project.list`. On desktop, `project.current` can identify the mounted project.
2. Read `control.capabilities`.
3. Read `control.snapshot` and keep its revision.
4. Build V1 actions from IDs in that snapshot.
5. Preview the exact request with `control.preview`.
6. If preview requires approval, request it with `control.requestApproval`.
7. Commit the same request with a stable idempotency key.
8. Fetch a fresh snapshot. Use history when you need an audit record.

Capabilities and snapshots use the V2 representation. Mutation, approval, history, and recovery requests keep the V1 compatibility envelope.

## Pick the right target

Project control has two targets.

`cloud` addresses an authenticated shared project through the Worker and Convex.

`desktop` addresses the project mounted in the Electron app. Desktop can also advertise local-only project actions such as VST parameter changes.

`project.current` works only on desktop. Cloud discovery uses `project.list`.

Transport, diagnostics, import/export, and VST discovery are desktop runtime operations. They are not project actions.

## Discover before you write

Do not guess IDs from filenames, URLs, UI labels, or host status.

```json
{"jsonrpc":"2.0","id":1,"method":"project.list","params":{}}
```

For the mounted desktop project:

```json
{"jsonrpc":"2.0","id":2,"method":"project.current","params":{}}
```

Then read capabilities and the snapshot:

```json
{"jsonrpc":"2.0","id":3,"method":"control.capabilities","params":{}}
```

```json
{"jsonrpc":"2.0","id":4,"method":"control.snapshot","params":{"projectId":"project-1"}}
```

Cloud capabilities currently list 49 action kinds. Desktop project control lists those 49 plus `external-plugin.parameters.set` when the local project supports it.

## References

Use a persisted ID from the latest snapshot:

```json
{"source":"persisted","id":"track-1"}
```

A client reference is only for an entity created earlier in the same request, and only where the schema allows it:

```json
{"source":"client","clientRef":"new-track"}
```

Client references do not survive across requests. Do not use them as a substitute for a fresh snapshot.

## Preview, approval, and commit

### Preview

Run `control.preview` before every mutation. Preview validates the request without changing project state. It returns the digest, resolved references, warnings, change summary, revisions, and approval requirement.

Do not edit the request after preview. If the payload changes, preview again.

### Approval

If `preview.approval.required` is true, call `control.requestApproval` with the same project, revision, and ordered actions.

Approval is tied to the request digest and selected action indexes. It expires after 600 seconds. A token for one request cannot authorize another request.

### Commit

Send the exact previewed request to `control.commit`. Include a stable `idempotencyKey` and the approval token only when approval is required.

Replaying the same request with the same key is safe. Sending a different request with the same key returns an idempotency conflict.

After commit, read a fresh snapshot and verify the result.

## Revision conflicts

If commit returns `revision-conflict`, throw away the stale request.

Fetch a new snapshot. Resolve IDs again. Rebuild the actions. Preview again. Request approval again if needed. Then commit the rebuilt request.

Do not retry the old request unchanged.

## Action inventory

Cloud project control currently exposes these 49 action kinds.

### Project and tracks

```text
project.rename
project.settings.set
track.create
track.rename
track.routing.set
track.reorder
track.group.set
track.delete
track.collapsed.set
track.color.set
track.color.cascade
track.ungroup
```

`track.create` without `color` gives the track the next colour of the shared track palette (`TRACK_COLOR_PALETTE` in `@daw-browser/shared`): the palette colour used by the fewest existing tracks, first in palette order. The planner, local control and Convex control all use `nextTrackColor`, so a preview and its commit agree. An explicit `color` always wins.

When `project.settings.set` changes `tempoBpm`, it also moves clips, automation points, the loop brace, and locators to preserve their beat positions. Unwarped audio keeps its duration in seconds while its start follows the beat; this is an intentional V1 mutation semantic change, and a change that would move more than 8,000 clips, automation lanes and locators is refused with `limit-exceeded`.

### Mixer

```text
track.mix.set
master.volume.set
```

`track.mix.set` accepts any non-empty combination of `volume` (`0..2`),
`pan` (`-1..1`), `muted`, and `soloed`. The V2 track snapshot reports `pan`,
with `0` meaning centered and also the default for older tracks without a
stored pan value.

`track.routing.set` send amounts are stored clamped to `0..1` (the schema accepts up to `2`); an amount at or
under `0.0001` removes the send.

### Clips and timeline

```text
clip.midi.create
clip.move
clip.timing.set
clip.rename
clip.delete
clip.audio.create
clip.source.set
clip.midi.set
clip.fades.set
clip.audioWarp.set
clip.color.set
timeline.range.delete
```

### Built-in processors

```text
instrument.set
instrument.remove
arpeggiator.set
arpeggiator.remove
```

### Effects

```text
effect.upsert
effect.remove
effect.reorder
```

### Automation and routing

```text
automation.set
automation.delete
sidechain.set
sidechain.remove
```

### Project MIDI mappings

```text
midi.mapping.add
midi.mapping.update
midi.mapping.restore
midi.mapping.remove
```

A mapping binds a MIDI source (CC, pitch bend, channel pressure, poly pressure or note) to one automation parameter of a track or the master. `outputMin` and `outputMax` use parameter units; `outputMin > outputMax` inverts the sweep. Mappings are project data, listed in the V2 snapshot as `midiMappings`; the V1 snapshot does not carry them. `midi.mapping.update` replaces the stored mapping with the same ID. Any number of mappings may share a source or a target, and a mapping stays when its target track is deleted. `midi.mapping.restore` exists for history replay only: undo of a removal and redo of an add use it to put a stored record back exactly as it was, even when its target track or processor is gone. It is rejected when the ID already exists and does not check the target, so a new mapping always goes through `midi.mapping.add`, which does. Mapping edits are not destructive, so they never need approval.

Mappings that older projects kept on MIDI clips (`clip.midi.mappings`) move into the project list once, when the owner opens the project (`migrateLocalLegacyMidiMappings` for local projects, `midiMappingsMigration.migrateLegacy` for cloud projects). The move is one transaction and one revision: each mapping keeps its ID and targets the clip's track (and effect instance), an identical duplicate is kept once, a different mapping that reuses an ID gets `<id>~<clipId>`, and every mapping on a parameter is kept. The clips' `mappings` are then empty and a project marker (`midi-mappings-migrated` local, `midiMappingsMigratedAt` cloud) makes a retry a no-op. A migration that would exceed the project mapping limit fails without changing anything and retries on the next open. It is not a control action and has no history entry.

Enter MIDI Map Mode with Cmd/Ctrl+M or the desktop Edit MIDI Map menu. Mapped moves override automation until Re-enable Automation. The final value is saved once the move settles, without adding an undo entry.

Mappings respond to hardware MIDI input only; recorded controller data in clips does not drive mapped parameters.

### Project locators

```text
locator.add
locator.update
locator.restore
locator.remove
```

A locator is a named point in project time: `{ id, timeSec, name? }` with `timeSec >= 0` and a name of 1 to 128 characters. Locators are project data, listed in the V2 snapshot as `locators` ordered by time, then ID; the V1 snapshot does not carry them. A project holds at most 1000. `locator.add` refuses an ID that exists (`validation`) and a full project (`limit-exceeded`). `locator.update` replaces the stored locator with the same ID and `locator.remove` deletes one; both return `not-found` for an unknown ID. `locator.restore` exists for history replay only: undo of a removal and redo of an add use it to put a stored record back, and it is rejected when the ID already exists. Locators only move the playhead; they do not launch and have no quantization. None of the actions needs approval and all are idempotent by key. `locator.remove` captures the removed record as a recovery.

### Track freezes

```text
track.freeze.set
track.freeze.clear
```

A freeze replaces a track's live devices with audio the client rendered. `track.freeze.set` stores that render: `freezeId`, `segments` (each names a freeze-kind asset of this project with `startSec`, `durationSec`, `sampleRate` and `channelCount`), `windows`, `clipWindowIds` (clip ID to window ID), `renderedBpm`, `renderedWith` and the `fingerprints` (`lockedInputs` and `clips`) of the track as it was rendered. Upload the freeze assets first; the control path never uploads audio. `track.freeze.clear` removes the record of a track and keeps its assets.

Preview rejects a `set` with `validation` unless the track is an audio or instrument track with at least one clip, not a sidechain target or group/return; every segment asset exists in the project, is a freeze asset and is not used by another track's freeze; every window names a segment and every `clipWindowIds` entry names a window and a clip on the track; and `fingerprints.lockedInputs` matches the track as it is now. Changed devices, device automation or instrument samples make the frozen audio wrong, so the set is refused: take a fresh snapshot, render again and rebuild the action. Clip edits are legal on a frozen track, so `fingerprints.clips` is not compared; it is kept as the record's clips fingerprint at freeze time, which marks the freeze as edited. This lets undo and redo of Freeze and Unfreeze replay after clip edits. Setting a freeze on an already frozen track replaces it. Both actions are idempotent by key, need no approval and obey the frozen-track edit guards. Frozen tracks appear in the V2 snapshot as `trackFreezes`; the V1 snapshot does not carry them. Deleting a frozen track removes its freeze, and an asset a freeze uses cannot be deleted. Undoing that delete in the app sets the freeze again through `track.freeze.set`; if the assets are gone or the devices changed the preview refuses and the track comes back unfrozen.

### Assets and recovery

```text
asset.delete
recovery.restore
```

Desktop project control can add one local-only action:

```text
external-plugin.parameters.set
```

This list is documentation. The capabilities response is the authority for the current project.

## VST parameters

VST3 runs only in the desktop app.

Use these runtime reads to inspect the native host:

```text
host.vst.instances
host.vst.parameters
```

To change a VST parameter, first confirm that local project capabilities include:

```text
external-plugin.parameters.set
```

Then build the processor and target references from the latest project snapshot and use the normal preview and commit flow.

Public control does not currently provide arbitrary plugin insertion, removal, scanner control, worker process control, or arbitrary editor-window control. Do not reach into Electron or native internals to fake those operations.

Read [native-vst3.md](native-vst3.md) before working on plugin trust, state, recovery, or packaged acceptance.

## Desktop runtime operations

The desktop runtime catalog is:

```text
host.status
host.vst.instances
host.vst.parameters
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

These commands act on the attached host. They do not replace project control.

`daw-control rpc --target host` carries project-control JSONL. Use the named host commands or MCP host tools for transport, diagnostics, import/export, and VST reads.

Do not read registration files or socket paths by hand when the desktop client can connect for you.

## Cloud assets

Assets are project resources, not extra action kinds.

```text
POST   /api/control/v1/projects/:projectId/assets
GET    /api/control/v1/projects/:projectId/assets/:assetId/content
DELETE /api/control/v1/projects/:projectId/assets/:assetId
POST   /api/control/v1/projects/:projectId/asset-folders
PATCH  /api/control/v1/projects/:projectId/asset-folders/:folderId
DELETE /api/control/v1/projects/:projectId/asset-folders/:folderId
PATCH  /api/control/v1/projects/:projectId/assets/:assetId/folder
```

Small uploads use the bounded `/api/samples` multipart endpoint and require project write access, `Content-Length`, `Idempotency-Key`, and `x-content-sha256`; the file remains capped at 10 MiB. Larger audio uses `/api/resumable-uploads`, whose server-owned Convex session records enforce fixed 8 MiB R2 parts, leases, quotas, expiry, and authoritative completion parts. The 8 MiB request body is below Cloudflare's 100 MiB minimum account request limit, and 10,000 parts derive an 80,000 MiB (approximately 83.9 GB) maximum resumable object size. The Worker streams the completed R2 object through bounded digest and MediaBunny metadata inspection before creating the asset. Resumable multipart cleanup is worker-reconciled and uses the existing R2 delete backoff queue for completed object keys.

A project action may refer to an asset ID returned by project state. It must not invent an R2 key.

Other project resource routes include `/api/samples`, `/api/exports`, `/api/export/:projectId`, and `/api/cloud-backups`.

## Recoveries

`control.recoveries` lists active recovery records. They expire after seven days.

Current recovery kinds are:

```text
clip.delete
effect.remove
instrument.remove
arpeggiator.remove
automation.delete
sidechain.remove
asset.delete
track.freeze.set
track.freeze.clear
locator.remove
track.delete
track.ungroup
timeline.range.delete
```

`track.freeze.clear` captures the removed freeze record; `track.freeze.set` captures the record it replaced (nothing, when the track was not frozen). Restoring puts the record back unless its track is gone or its assets are missing or used by another freeze. `locator.remove` captures the removed locator; restoring puts it back unless a locator with that ID exists again.

Restore one with `recovery.restore` and the persisted recovery ID returned by the recovery list or a commit result. Read a fresh snapshot after restore.

## Do not bypass the control path

Do not:

- mutate Convex directly instead of using project control
- edit IndexedDB project records directly
- send raw native frames when a public client exists
- skip preview or required approval
- invent project, track, clip, processor, asset, or recovery IDs
- assume a local-only action exists on cloud
- mutate VST state artifacts by hand
- log approval tokens, bearer tokens, registration secrets, actor credentials, socket paths, or private object keys
- describe VST worker processes as a security sandbox

## Examples

The IDs below are examples. A real client must use IDs from discovery and the latest snapshot.

### Rename a track

Preview this request first:

```json
{
  "version":"v1",
  "projectId":"project-1",
  "expectedRevision":4,
  "actions":[
    {
      "kind":"track.rename",
      "track":{"source":"persisted","id":"track-1"},
      "name":"Bass"
    }
  ]
}
```

If preview succeeds without approval, commit the same actions with an idempotency key:

```json
{
  "version":"v1",
  "projectId":"project-1",
  "expectedRevision":4,
  "idempotencyKey":"rename-track-project-1-revision-4",
  "actions":[
    {
      "kind":"track.rename",
      "track":{"source":"persisted","id":"track-1"},
      "name":"Bass"
    }
  ]
}
```

### Delete a track with approval

Preview:

```json
{
  "version":"v1",
  "projectId":"project-1",
  "expectedRevision":8,
  "actions":[
    {
      "kind":"track.delete",
      "track":{"source":"persisted","id":"track-2"}
    }
  ]
}
```

Request approval with the same project, revision, and actions. Commit only with the returned token:

```json
{
  "version":"v1",
  "projectId":"project-1",
  "expectedRevision":8,
  "idempotencyKey":"delete-track-project-1-revision-8",
  "approvalToken":"APPROVAL_TOKEN_PLACEHOLDER_32_CHARS",
  "actions":[
    {
      "kind":"track.delete",
      "track":{"source":"persisted","id":"track-2"}
    }
  ]
}
```

The placeholder is not a real token. Never transmit it.

### Change a VST parameter

Use this only when local capabilities include `external-plugin.parameters.set`:

```json
{
  "version":"v1",
  "projectId":"project-1",
  "expectedRevision":7,
  "actions":[
    {
      "kind":"external-plugin.parameters.set",
      "target":{"kind":"track","track":{"source":"persisted","id":"track-1"}},
      "processor":{"source":"persisted","id":"processor-1"},
      "changes":[{"parameterId":42,"normalizedValue":0.625}]
    }
  ]
}
```

Preview and commit it like any other project mutation.

### Restore a recovery

```json
{
  "version":"v1",
  "projectId":"project-1",
  "expectedRevision":9,
  "actions":[
    {
      "kind":"recovery.restore",
      "recovery":{"id":"recovery-1"}
    }
  ]
}
```

The recovery ID must come from `control.recoveries` or a previous commit result.

## Public clients

`@daw-browser/control-sdk` provides the typed project client, JSONL adapter, and REST compatibility client. `@daw-browser/control-sdk/desktop` provides `connectDesktopControl`.

The `daw-control` CLI supports cloud and desktop project control plus separate host commands. MCP prefers `control_capabilities_v2` and `control_snapshot_v2` for reads. The unsuffixed read tools remain for V1 compatibility.

Use the supported authenticated clients. Do not print or persist credentials, registration secrets, socket paths, or private object keys.
