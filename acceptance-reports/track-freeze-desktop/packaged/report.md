# Packaged Track Freeze campaign: real VST3 (ValhallaSupermassive)

**Overall:** PASS

Run `2026-12-03T17-14-46.578Z-06e75b21`. Build: `{"gitHead":"795f11a7985de0fcaab5ba888c02dbf23f3c3fdc","asarBytes":7361311,"asarMtime":"2026-12-03T17:14:09.802Z","asarSha256":"4593995b3240357153a3215013168eb688dd4a54667789034b1f51f94526d218","nativeHostBytes":1419160,"nativeHostSha256":"7ec21720ee299adae9cc94f77425c714173db88b5bf688783c18251891936d37","pluginBundle":"/Library/Audio/Plug-Ins/VST3/ValhallaSupermassive.vst3","pluginInfoPlist":"34a107b34204743a55c68a4919bab398ded607593da52e30fbbc5875fa730cec"}`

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
| 6a-browser-tempo-change-after-playing | PASS |
| 6b-browser-tempo-change-fresh-session | PASS |
| 6c-browser-tempo-change-after-page-reload | PASS |
| 6d-browser-tempo-change-faster-fresh-session | PASS |
| 7a-fresh-copy-matches-export-A | PASS |
| 7b-bounce-track-in-place | PASS |
| 7c-export-after-bounce-null-test | PASS |
| 7d-undo-restores-device | PASS |

## 1-project-and-plugin: PASS

```json
{
  "projectId": "project:8708efc4-51a0-4444-837b-7ebd18cf2211",
  "leadTrackId": "track:c48b43d2-e29b-4fc0-9aaf-895416a9ea47",
  "processorId": "external-plugin:8eea7f39-b13a-4265-bedc-6830cb024975",
  "instanceId": "8eea7f39-b13a-4265-bedc-6830cb024975",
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
  "freezeSeconds": 3.43,
  "renderedBpm": 120,
  "segments": [
    {
      "assetKey": "asset:a5e0df1e-546d-4d3f-b4fe-688e6d2cac2f",
      "startSec": 0,
      "durationSec": 12,
      "sampleRate": 48000,
      "channelCount": 2,
      "id": "b99e4dc8-3fda-4ba3-9217-c396167991f1"
    }
  ],
  "vst3": [
    {
      "instanceId": "8eea7f39-b13a-4265-bedc-6830cb024975",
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
  "archiveSha256": "0d7cd133200faa6927ebde4e82ef803f9bfbffa7820a099e2f4459691eeb20bf",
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
      "id": "asset:a5e0df1e-546d-4d3f-b4fe-688e6d2cac2f",
      "sourceKind": "freeze"
    }
  ],
  "externalProcessorEntities": 1
}
```


## 5b-browser-restore: PASS

```json
{
  "restoredProjectId": "project:65be3985-0cd9-493d-8535-9f783bd0e1b3",
  "desktopOnlyCount": 0,
  "frozenBadge": "Frozen · 120 BPM",
  "badgeTextSeen": "Frozen · 120 BPM Master Master",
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
    "capturedFrames": 777984,
    "peak": 0.9363045692443848,
    "rms": 0.10183658809351828,
    "startDelayMsFromSpaceKey": 206.5,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 3329,
    "lastAudibleFrameAfterOnsetSec": 12.24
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
    "capturedFrames": 706560,
    "peak": 0.7637700438499451,
    "rms": 0.08807888629125256,
    "startDelayMsFromSpaceKey": 3457.8,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 166656,
    "lastAudibleFrameAfterOnsetSec": 10.693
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


## 6a-browser-tempo-change-after-playing: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 13.11,
  "renderedBpm": 120,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "baselineStartDelayMs": 206.5,
  "stretched": {
    "sampleRate": 48000,
    "capturedFrames": 1137152,
    "peak": 0.7637700438499451,
    "rms": 0.07002567336455662,
    "startDelayMsFromSpaceKey": 4073,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 195840,
    "lastAudibleFrameAfterOnsetSec": 13.111
  },
  "lastAudibleRatioStretchedOverBaseline": 1.0712
}
```
- Sequence of the brief: play at the frozen tempo, stop, change the tempo, play again, in one session.

## 6b-browser-tempo-change-fresh-session: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 13.11,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 1128704,
    "peak": 0.7637700438499451,
    "rms": 0.08607473238159821,
    "startDelayMsFromSpaceKey": 4033.3,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 185601,
    "lastAudibleFrameAfterOnsetSec": 13.49
  },
  "startDelayMs": 4033.3,
  "startDelayMsAtRenderedTempo": 206.5
}
```
- Isolation run (fresh-session).

## 6c-browser-tempo-change-after-page-reload: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 13.11,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 1123072,
    "peak": 0.8098392486572266,
    "rms": 0.08544333328301722,
    "startDelayMsFromSpaceKey": 3375.4,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 155393,
    "lastAudibleFrameAfterOnsetSec": 13.234
  },
  "startDelayMs": 3375.4,
  "startDelayMsAtRenderedTempo": 206.5
}
```
- Isolation run (after-page-reload).

## 6d-browser-tempo-change-faster-fresh-session: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 10.91,
  "projectBpm": 132,
  "expectedStretchRatio": 0.9091,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 980992,
    "peak": 0.9337345957756042,
    "rms": 0.08587733352342851,
    "startDelayMsFromSpaceKey": 3036.7,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 141313,
    "lastAudibleFrameAfterOnsetSec": 11.037
  },
  "startDelayMs": 3036.7,
  "startDelayMsAtRenderedTempo": 206.5
}
```
- Isolation run (faster-fresh-session).

## 7a-fresh-copy-matches-export-A: PASS

```json
{
  "before": {
    "name": "Freeze Lead",
    "kind": "instrument",
    "processorKinds": [
      "external-vst3",
      "instrument"
    ],
    "clips": [
      {
        "name": "Lead phrase",
        "startSec": 0,
        "duration": 2,
        "hasMidi": true
      }
    ]
  },
  "versusExportA": {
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
  "note": "The fresh unfrozen project is rebuilt the same way as the frozen one (same notes, synth, Valhalla and tail settings), so its live export must match export A."
}
```


## 7b-bounce-track-in-place: PASS

```json
{
  "bounceSeconds": 2.109,
  "trackIdKept": true,
  "before": {
    "name": "Freeze Lead",
    "kind": "instrument",
    "processorKinds": [
      "external-vst3",
      "instrument"
    ],
    "clips": [
      {
        "name": "Lead phrase",
        "startSec": 0,
        "duration": 2,
        "hasMidi": true
      }
    ]
  },
  "after": {
    "name": "Freeze Lead (Bounce)",
    "kind": "audio",
    "processorKinds": [],
    "clips": [
      {
        "name": "Lead phrase",
        "startSec": 0,
        "duration": 2,
        "hasMidi": false
      },
      {
        "name": "Lead phrase",
        "startSec": 2,
        "duration": 10,
        "hasMidi": false
      }
    ]
  },
  "clipsEndSec": 12,
  "freezeRecordsLeft": 0
}
```


## 7c-export-after-bounce-null-test: PASS

```json
{
  "file": "export-C-bounced.wav (kept locally)",
  "sha256": "2ba946d5120e74ab3f677a657ab951a65d5609dd7bdd2e98042f7e10ba9a041f",
  "nullWindowSeconds": [
    0,
    12
  ],
  "inRange": {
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
  "pastRangeA": {
    "peak": 0.05227101594209671,
    "rms": 0.008070307510789375
  },
  "pastRangeC": {
    "peak": 0,
    "rms": 0
  }
}
```
- Same criteria as step 4: bit-level null over the rendered range; past it the live render keeps ringing and the bounced audio ends.

## 7d-undo-restores-device: PASS

```json
{
  "restored": {
    "name": "Freeze Lead",
    "kind": "instrument",
    "processorKinds": [
      "external-vst3",
      "instrument"
    ],
    "clips": [
      {
        "name": "Lead phrase",
        "startSec": 0,
        "duration": 2,
        "hasMidi": true
      }
    ]
  },
  "before": {
    "name": "Freeze Lead",
    "kind": "instrument",
    "processorKinds": [
      "external-vst3",
      "instrument"
    ],
    "clips": [
      {
        "name": "Lead phrase",
        "startSec": 0,
        "duration": 2,
        "hasMidi": true
      }
    ]
  }
}
```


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
- `01-plugin-trust-and-scan.png`
- `08-bounce-track-menu.png`
- `09-bounced-track.png`
- `10-bounce-undone.png`
