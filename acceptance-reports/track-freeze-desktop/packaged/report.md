# Packaged Track Freeze campaign: real VST3 (ValhallaSupermassive)

**Overall:** FAIL (5b-browser-restore, 6a-browser-tempo-change-after-playing, 6b-browser-tempo-change-fresh-session, 6c-browser-tempo-change-after-page-reload, 6d-browser-tempo-change-faster-fresh-session, 7c-export-after-bounce-null-test)

Run `2026-12-03T16-04-00.928Z-2c2adf5f`. Build: `{"gitHead":"b43216c4aa03d3fb357e447d3579ea31265b24d7","asarBytes":7361191,"asarMtime":"2026-12-03T16:00:10.879Z","asarSha256":"ad406639ed41455904a36a9e069cf2c9470b989449b7ff66c1f0f47d2d737cb2","nativeHostBytes":1419160,"nativeHostSha256":"7ec21720ee299adae9cc94f77425c714173db88b5bf688783c18251891936d37","pluginBundle":"/Library/Audio/Plug-Ins/VST3/ValhallaSupermassive.vst3","pluginInfoPlist":"34a107b34204743a55c68a4919bab398ded607593da52e30fbbc5875fa730cec"}`

| Step | Result |
|---|---|
| 1-project-and-plugin | PASS |
| 1b-long-tail-settings | PASS |
| 2-export-A-live | PASS |
| 3-freeze | PASS |
| 4-export-B-frozen-null-test | PASS |
| 5a-backup-archive | PASS |
| 5b-browser-restore | FAIL |
| 5c-browser-plays-frozen-track | PASS |
| 5d-browser-frozen-track-alone-vs-frozen-file | PASS |
| 6a-browser-tempo-change-after-playing | FAIL |
| 6b-browser-tempo-change-fresh-session | FAIL |
| 6c-browser-tempo-change-after-page-reload | FAIL |
| 6d-browser-tempo-change-faster-fresh-session | FAIL |
| 7a-fresh-copy-matches-export-A | PASS |
| 7b-bounce-track-in-place | PASS |
| 7c-export-after-bounce-null-test | FAIL |
| 7d-undo-restores-device | PASS |

## 1-project-and-plugin: PASS

```json
{
  "projectId": "project:5ddd7c28-bb17-449d-8f56-a76d2f9f2897",
  "leadTrackId": "track:a67ed5c7-f30d-4a24-a65e-55de4c149ccb",
  "processorId": "external-plugin:9fd056f5-8211-4712-8d64-0cd4dd8d43dc",
  "instanceId": "9fd056f5-8211-4712-8d64-0cd4dd8d43dc",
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
  "freezeSeconds": 2.161,
  "renderedBpm": 120,
  "segments": [
    {
      "assetKey": "asset:6027d367-e67a-4aac-9f53-6ec5a21e1997",
      "startSec": 0,
      "durationSec": 12,
      "sampleRate": 48000,
      "channelCount": 2,
      "id": "59901801-f1cf-454e-9ea0-ad66d5d0d7d9"
    }
  ],
  "vst3": [
    {
      "instanceId": "9fd056f5-8211-4712-8d64-0cd4dd8d43dc",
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
  "archiveSha256": "a705aeb8e82a581861670a94b027d652e19bb9b13b49cb427439cb5d06776cb1",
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
      "id": "asset:6027d367-e67a-4aac-9f53-6ec5a21e1997",
      "sourceKind": "freeze"
    }
  ],
  "externalProcessorEntities": 1
}
```


## 5b-browser-restore: FAIL

```json
{
  "restoredProjectId": "project:ba3bc478-15c3-4fb2-bad3-dcc31f8a2cec",
  "desktopOnlyCount": 0,
  "frozenBadge": null,
  "badgeTextSeen": "Frozen · needs refreeze Master Master",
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
    "capturedFrames": 696320,
    "peak": 0.8671760559082031,
    "rms": 0.10657425492568778,
    "startDelayMsFromSpaceKey": 156.1,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 513,
    "lastAudibleFrameAfterOnsetSec": 12.112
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
    "capturedFrames": 703232,
    "peak": 0.7637700438499451,
    "rms": 0.08840550225151605,
    "startDelayMsFromSpaceKey": 344.2,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 16896,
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
  "expectedFrozenAudioEndsAtSec": 13.33,
  "renderedBpm": 120,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "baselineStartDelayMs": 156.1,
  "stretched": {
    "sampleRate": 48000,
    "capturedFrames": 852736,
    "peak": 0.704986572265625,
    "rms": 0.04917773049203962,
    "startDelayMsFromSpaceKey": 1373.3,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 65792,
    "lastAudibleFrameAfterOnsetSec": 2
  },
  "lastAudibleRatioStretchedOverBaseline": 0.1651
}
```
- Sequence of the brief: play at the frozen tempo, stop, change the tempo, play again, in one session.

## 6b-browser-tempo-change-fresh-session: FAIL

```json
{
  "expectedFrozenAudioEndsAtSec": 13.33,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 843264,
    "peak": 0.87650066614151,
    "rms": 0.07475038511033771,
    "startDelayMsFromSpaceKey": 1261.2,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 49153,
    "lastAudibleFrameAfterOnsetSec": 2.133
  },
  "startDelayMs": 1261.2,
  "startDelayMsAtRenderedTempo": 156.1
}
```
- Isolation run (fresh-session).

## 6c-browser-tempo-change-after-page-reload: FAIL

```json
{
  "expectedFrozenAudioEndsAtSec": 13.33,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 838400,
    "peak": 0.8830560445785522,
    "rms": 0.07566673448329829,
    "startDelayMsFromSpaceKey": 1075.5,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 42497,
    "lastAudibleFrameAfterOnsetSec": 2.101
  },
  "startDelayMs": 1075.5,
  "startDelayMsAtRenderedTempo": 156.1
}
```
- Isolation run (after-page-reload).

## 6d-browser-tempo-change-faster-fresh-session: FAIL

```json
{
  "expectedFrozenAudioEndsAtSec": 10.91,
  "projectBpm": 132,
  "expectedStretchRatio": 0.9091,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 689408,
    "peak": 0.9211623668670654,
    "rms": 0.10431689881491323,
    "startDelayMsFromSpaceKey": 5116.9,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 232449,
    "lastAudibleFrameAfterOnsetSec": 8.992
  },
  "startDelayMs": 5116.9,
  "startDelayMsAtRenderedTempo": 156.1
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
  "bounceSeconds": 2.44,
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


## 7c-export-after-bounce-null-test: FAIL

```json
{
  "error": "Native export did not complete: {\"status\":\"failed\",\"job\":{\"id\":\"export-217efcd9-4ca8-4fa2-8b9b-2ddfb7779022\",\"error\":\"Native export mapped source \\\"asset:dad7f1fd-b42a-4ed3-bc97-7f9fb8cd536a\\\" resolves inconsistently.\",\"errorOwner\":\"export\",\"outputs\":[]}}"
}
```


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
