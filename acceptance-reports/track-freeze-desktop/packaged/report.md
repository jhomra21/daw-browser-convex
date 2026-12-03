# Packaged Track Freeze campaign: real VST3 (ValhallaSupermassive)

**Overall:** FAIL (6a-browser-tempo-change-after-playing, 6b-browser-tempo-change-fresh-session, 6c-browser-tempo-change-after-page-reload, 6d-browser-tempo-change-faster-fresh-session)

Run `2026-12-03T05-04-30.774Z-9f8b15c8`. Build: `{"gitHead":"4e7d1a6f7b0e99fa7a26dd50545e0dd551f9bd00","asarBytes":7332026,"asarMtime":"2026-12-03T04:43:51.196Z","asarSha256":"ac9eb673135b1ae5f7659cdd3948df48f1d16f3e8969fa7f38c8e5a7a1617645","nativeHostBytes":1419160,"nativeHostSha256":"7ec21720ee299adae9cc94f77425c714173db88b5bf688783c18251891936d37","pluginBundle":"/Library/Audio/Plug-Ins/VST3/ValhallaSupermassive.vst3","pluginInfoPlist":"34a107b34204743a55c68a4919bab398ded607593da52e30fbbc5875fa730cec"}`

| Step | Result |
|---|---|
| 1-project-and-plugin | PASS |
| 1b-long-tail-settings | PASS |
| 2-export-A-live | PASS |
| 3-freeze | PASS |
| 4-export-B-frozen-null-test | PASS |
| 5a-backup-archive | PASS |
| 5b-browser-restore | PASS |
| 5c-browser-plays-frozen-track | PASS |
| 5d-browser-frozen-track-alone-vs-frozen-file | PASS |
| 6a-browser-tempo-change-after-playing | FAIL |
| 6b-browser-tempo-change-fresh-session | FAIL |
| 6c-browser-tempo-change-after-page-reload | FAIL |
| 6d-browser-tempo-change-faster-fresh-session | FAIL |

## 1-project-and-plugin: PASS

```json
{
  "projectId": "project:cc0bc478-7a02-489e-a182-664c595a5cc7",
  "leadTrackId": "track:0e521616-7ef9-4e9e-96b3-8440a2d51e32",
  "processorId": "external-plugin:f6c63c8a-eaf5-4ab4-bbd0-dfad3ffccb5f",
  "instanceId": "f6c63c8a-eaf5-4ab4-bbd0-dfad3ffccb5f",
  "parameterCount": 19
}
```


## 1b-long-tail-settings: PASS

```json
{
  "parameterOverrides": {
    "48": 0.8,
    "54": 0.85,
    "55": 0.7
  },
  "settings": [
    {
      "parameterId": 48,
      "normalizedValue": 0.8
    },
    {
      "parameterId": 54,
      "normalizedValue": 0.85
    },
    {
      "parameterId": 55,
      "normalizedValue": 0.7
    }
  ]
}
```


## 2-export-A-live: PASS

```json
{
  "file": "export-A-live.wav (kept locally)",
  "sha256": "fd23a0d0079037ec1890ef5ec5aac103da1c408cf552c4395c4bedc535b43ccf",
  "frames": 768000,
  "peak": 0.9471898674964905,
  "rms": 0.10090648623268483,
  "tailRmsAfterPhraseAnd2s": 0.04308389570419689,
  "tailPeakAfterPhraseAnd2s": 0.42738276720046997,
  "tailAudible": true
}
```


## 3-freeze: PASS

```json
{
  "freezeSeconds": 1.688,
  "renderedBpm": 120,
  "segments": [
    {
      "assetKey": "asset:959f0c7c-81be-41ee-8418-f0e3da6ed3da",
      "startSec": 0,
      "durationSec": 12,
      "sampleRate": 48000,
      "channelCount": 2,
      "id": "de95553e-1c94-4302-ac0d-aa70a3454272"
    }
  ],
  "vst3": [
    {
      "instanceId": "f6c63c8a-eaf5-4ab4-bbd0-dfad3ffccb5f",
      "pluginId": "565354734D617376616C68616C6C6173",
      "bundleFingerprint": "0db70288522e217dd5a3c3690e3d9da2416a0019aa2def7e956e938af35a0a16"
    }
  ]
}
```


## 4-export-B-frozen-null-test: PASS

```json
{
  "file": "export-B-frozen.wav (kept locally)",
  "sha256": "2ba946d5120e74ab3f677a657ab951a65d5609dd7bdd2e98042f7e10ba9a041f",
  "identicalBytesToA": false,
  "nullWindowSeconds": [
    0,
    12
  ],
  "inSegment": {
    "a": {
      "peak": 0.9471898674964905,
      "rms": 0.11642357434813758,
      "frames": 576000,
      "sampleRate": 48000,
      "channels": 2
    },
    "b": {
      "peak": 0.9471898674964905,
      "rms": 0.11642357434813758,
      "frames": 576000
    },
    "lagZero": {
      "residualRmsDb": -999,
      "residualPeak": 0,
      "frames": 576000
    },
    "bestLagWithinFiftyMs": {
      "lagFrames": 0,
      "residualRmsDb": -999
    },
    "firstAudibleFrameA": 0,
    "firstAudibleFrameB": 0,
    "lastAudibleFrameA": 575999,
    "lastAudibleFrameB": 575999
  },
  "pastSegmentA": {
    "peak": 0.05227101594209671,
    "rms": 0.008070307510789375
  },
  "pastSegmentB": {
    "peak": 0,
    "rms": 0
  },
  "fromFrozenFile": true
}
```
- Valhalla modulation was left at its default (ModDepth 0.5); the in-segment residual is the measure of whether it is time-invariant across the live and the frozen render.

## 5a-backup-archive: PASS

```json
{
  "archiveBytes": 4621196,
  "archiveSha256": "3254bc330fadf8f21e0742cf140a8bde4f7599ca84f049376340bbfb181327e3",
  "entityKinds": [
    "clip",
    "effect",
    "external-plugin",
    "track",
    "track-freeze"
  ],
  "hasTrackFreezeEntity": true,
  "freezeAssetsInManifest": [
    {
      "id": "asset:959f0c7c-81be-41ee-8418-f0e3da6ed3da",
      "sourceKind": "freeze"
    }
  ],
  "externalProcessorEntities": 1
}
```


## 5b-browser-restore: PASS

```json
{
  "restoredProjectId": "project:ca32a550-da4c-4634-84fc-ccf389780480",
  "desktopOnlyCount": 0,
  "frozenBadge": "Frozen · 120 BPM",
  "tracksShown": [
    "Freeze Lead",
    "Plain Pad"
  ]
}
```


## 5c-browser-plays-frozen-track: PASS

```json
{
  "mix": {
    "sampleRate": 48000,
    "capturedFrames": 695296,
    "peak": 0.8987823724746704,
    "rms": 0.10675030059375415,
    "startDelayMsFromSpaceKey": 102.6,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 257,
    "lastAudibleFrameAfterOnsetSec": 12.037
  },
  "note": "Both tracks: the frozen Valhalla track and the live built-in synth track (the browser renders that synth itself, so the mix is not compared to the native export)."
}
```


## 5d-browser-frozen-track-alone-vs-frozen-file: PASS

```json
{
  "soloed": true,
  "lead": {
    "sampleRate": 48000,
    "capturedFrames": 696320,
    "peak": 0.7637700438499451,
    "rms": 0.08884319605402961,
    "startDelayMsFromSpaceKey": 127.3,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 5888,
    "lastAudibleFrameAfterOnsetSec": 12
  },
  "versusFrozenAssetFirstEightSeconds": {
    "a": {
      "peak": 0.9547125697135925,
      "rms": 0.14804467814519884,
      "frames": 384000,
      "sampleRate": 48000,
      "channels": 2
    },
    "b": {
      "peak": 0.7637700438499451,
      "rms": 0.11843574455641476,
      "frames": 384000
    },
    "lagZero": {
      "residualRmsDb": -13.98,
      "residualPeak": 0.19094252586364746,
      "frames": 384000
    },
    "bestLagWithinFiftyMs": {
      "lagFrames": 0,
      "residualRmsDb": -13.98
    },
    "firstAudibleFrameA": 0,
    "firstAudibleFrameB": 0,
    "lastAudibleFrameA": 383999,
    "lastAudibleFrameB": 383999
  },
  "gainFit": {
    "gain": 1.25,
    "residualRmsDbAfterGain": -152.05,
    "residualPeakAfterGain": 3.3929506315644176e-8
  },
  "frozenAssetSha256": "93dca01a44145dc12565fad975b2efbbac1a10a7f4c7ca30a69fc795678ea05b",
  "note": "Reference is the freeze asset read from the backup archive, both aligned at their first sample above 1e-3. gain is asset over capture: the session plays the asset times its inverse, the Lead track's mixer volume."
}
```


## 6a-browser-tempo-change-after-playing: FAIL

```json
{
  "renderedBpm": 120,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": "Playback unavailable Prepared Stretch artifact repository is disposed. OK Close",
  "baselineStartDelayMs": 102.6,
  "stretched": {
    "sampleRate": 48000,
    "capturedFrames": 844032,
    "peak": 0,
    "rms": 0,
    "startDelayMsFromSpaceKey": null,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": -1,
    "lastAudibleFrameAfterOnsetSec": 0
  },
  "lastAudibleRatioStretchedOverBaseline": 0
}
```
- Sequence of the brief: play at the frozen tempo, stop, change the tempo, play again, in one session.

## 6b-browser-tempo-change-fresh-session: FAIL

```json
{
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": "Playback unavailable Prepared Stretch artifact repository is disposed. OK Close",
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 840448,
    "peak": 0,
    "rms": 0,
    "startDelayMsFromSpaceKey": null,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": -1,
    "lastAudibleFrameAfterOnsetSec": 0
  },
  "startDelayMsAtRenderedTempo": 102.6
}
```
- Isolation run (fresh-session).

## 6c-browser-tempo-change-after-page-reload: FAIL

```json
{
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": "Playback unavailable Prepared Stretch artifact repository is disposed. OK Close",
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 837888,
    "peak": 0,
    "rms": 0,
    "startDelayMsFromSpaceKey": null,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": -1,
    "lastAudibleFrameAfterOnsetSec": 0
  },
  "startDelayMsAtRenderedTempo": 102.6
}
```
- Isolation run (after-page-reload).

## 6d-browser-tempo-change-faster-fresh-session: FAIL

```json
{
  "projectBpm": 132,
  "expectedStretchRatio": 0.9091,
  "playbackDialog": "Playback unavailable Prepared Stretch artifact repository is disposed. OK Close",
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 693504,
    "peak": 0,
    "rms": 0,
    "startDelayMsFromSpaceKey": null,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": -1,
    "lastAudibleFrameAfterOnsetSec": 0
  },
  "startDelayMsAtRenderedTempo": 102.6
}
```
- Isolation run (faster-fresh-session).

## Bugs

None recorded.

## Evidence

- `01-plugin-trust-and-scan.png`
- `02-project-with-valhalla.png`
- `03-frozen-track-device-locked.png`
- `04-browser-restored-frozen-track.png`
- `05-browser-playing-frozen-track.png`
- `06-browser-tempo-changed-playing.png`
- `07-browser-tempo-changed-fresh-session.png`
