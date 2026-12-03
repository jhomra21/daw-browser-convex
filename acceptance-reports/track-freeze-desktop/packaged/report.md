# Packaged Track Freeze campaign: real VST3 (ValhallaSupermassive)

**Overall:** PASS

Run `2026-12-03T16-44-36.564Z-dc2b6dbd`. Build: `{"gitHead":"3700c984ed5d608dc34dae293de199213f4806b5","asarBytes":7361264,"asarMtime":"2026-12-03T16:44:28.484Z","asarSha256":"be323ac05a4d3c3c86aa144c646504ad7ad2c2003646ad0ec000a14d1676e890","nativeHostBytes":1419160,"nativeHostSha256":"7ec21720ee299adae9cc94f77425c714173db88b5bf688783c18251891936d37","pluginBundle":"/Library/Audio/Plug-Ins/VST3/ValhallaSupermassive.vst3","pluginInfoPlist":"34a107b34204743a55c68a4919bab398ded607593da52e30fbbc5875fa730cec"}`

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
  "projectId": "project:97e60ec5-9868-427e-96b4-5954cdf5869f",
  "leadTrackId": "track:b05116de-1495-4c8d-875e-03c913d0432a",
  "processorId": "external-plugin:3268a987-67aa-4327-a48e-54ed38ca6442",
  "instanceId": "3268a987-67aa-4327-a48e-54ed38ca6442",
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
  "freezeSeconds": 2.013,
  "renderedBpm": 120,
  "segments": [
    {
      "assetKey": "asset:45257a08-257c-43d3-ab3f-c8f105c1d847",
      "startSec": 0,
      "durationSec": 12,
      "sampleRate": 48000,
      "channelCount": 2,
      "id": "a14ecf16-3e75-43f6-a353-7343ced21a80"
    }
  ],
  "vst3": [
    {
      "instanceId": "3268a987-67aa-4327-a48e-54ed38ca6442",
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
  "archiveSha256": "5f72e3cb994c98c83de2acd72f3dd61ed2c7b023852c7dffd7823378177b0945",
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
      "id": "asset:45257a08-257c-43d3-ab3f-c8f105c1d847",
      "sourceKind": "freeze"
    }
  ],
  "externalProcessorEntities": 1
}
```


## 5b-browser-restore: PASS

```json
{
  "restoredProjectId": "project:ec366255-c099-49fd-a920-f6bacbd34aee",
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
    "capturedFrames": 692224,
    "peak": 0.9640733003616333,
    "rms": 0.1073518547639888,
    "startDelayMsFromSpaceKey": 165.6,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 257,
    "lastAudibleFrameAfterOnsetSec": 12.128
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
    "capturedFrames": 697984,
    "peak": 0.7637700438499451,
    "rms": 0.08873723138044816,
    "startDelayMsFromSpaceKey": 188.4,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 9856,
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


## 6a-browser-tempo-change-after-playing: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 2,
  "renderedBpm": 120,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "baselineStartDelayMs": 165.6,
  "stretched": {
    "sampleRate": 48000,
    "capturedFrames": 556416,
    "peak": 0.704986572265625,
    "rms": 0.06088018684604277,
    "startDelayMsFromSpaceKey": 644.6,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 31872,
    "lastAudibleFrameAfterOnsetSec": 2
  },
  "lastAudibleRatioStretchedOverBaseline": 0.1649
}
```
- Sequence of the brief: play at the frozen tempo, stop, change the tempo, play again, in one session.

## 6b-browser-tempo-change-fresh-session: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 2,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 555008,
    "peak": 0.985248327255249,
    "rms": 0.0933590429992903,
    "startDelayMsFromSpaceKey": 695.9,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 28929,
    "lastAudibleFrameAfterOnsetSec": 2.032
  },
  "startDelayMs": 695.9,
  "startDelayMsAtRenderedTempo": 165.6
}
```
- Isolation run (fresh-session).

## 6c-browser-tempo-change-after-page-reload: PASS

```json
{
  "expectedFrozenAudioEndsAtSec": 2,
  "projectBpm": 108,
  "expectedStretchRatio": 1.1111,
  "playbackDialog": null,
  "played": {
    "sampleRate": 48000,
    "capturedFrames": 549376,
    "peak": 0.8976832628250122,
    "rms": 0.09170773168387393,
    "startDelayMsFromSpaceKey": 733.2,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 30209,
    "lastAudibleFrameAfterOnsetSec": 2.048
  },
  "startDelayMs": 733.2,
  "startDelayMsAtRenderedTempo": 165.6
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
    "capturedFrames": 979200,
    "peak": 0.9187551736831665,
    "rms": 0.08648354658584642,
    "startDelayMsFromSpaceKey": 3327.6,
    "startDelayResolutionMs": 2.7,
    "firstAudibleFrame": 153345,
    "lastAudibleFrameAfterOnsetSec": 11.016
  },
  "startDelayMs": 3327.6,
  "startDelayMsAtRenderedTempo": 165.6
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
  "bounceSeconds": 1.86,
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
