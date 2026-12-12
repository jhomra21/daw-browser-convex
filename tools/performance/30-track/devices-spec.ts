import { z } from "zod"
import type { ProjectSnapshotV2 } from "@daw-browser/control"

// The second performance project: the 30 audio tracks of the 30-track fixture plus built-in effects and instruments.
// The VST3 is not part of the archive; the macOS run adds it through the Effects browser (tools/performance/contract/measure-mac.ts).
export const devicesFixtureVersion = "30-track-devices-v1"
export const devicesProjectName = "30 Track Devices v1"
export const devicesArchiveName = `${devicesFixtureVersion}.dawproject`

const trackRange = (start: number, count: number) => Array.from({ length: count }, (_, offset) => start + offset)

export const devicesEffectPlan = [
  { effectKind: "compressor", trackIndexes: trackRange(0, 8) },
  { effectKind: "eq", trackIndexes: trackRange(0, 8) },
  { effectKind: "reverb", trackIndexes: trackRange(8, 4) },
  { effectKind: "delay", trackIndexes: trackRange(12, 4) },
] as const

export const devicesInstrumentPlan = [
  { instrumentKind: "synth", name: "Devices Synth", pitches: [60, 64, 67, 71] },
  { instrumentKind: "drum-rack", name: "Devices Drum Rack", pitches: [36, 38, 42, 46] },
  { instrumentKind: "sampler", name: "Devices Sampler", pitches: [48, 52, 55, 59] },
] as const

export const devicesMidiClipDurationSec = 8
export const devicesMidiNoteCount = 16

export const devicesExpectedCounts = {
  audioTracks: 30,
  instrumentTracks: devicesInstrumentPlan.length,
  effects: { compressor: 8, eq: 8, reverb: 4, delay: 4 },
  instruments: { synth: 1, "drum-rack": 1, sampler: 1 },
}

export const devicesFixtureResultSchema = z.union([
  z.object({ error: z.string().min(1) }).strict(),
  z.object({ tracks: z.number(), clips: z.number(), processors: z.number() }).strict(),
])

export const assertDevicesSnapshot = (snapshot: ProjectSnapshotV2): void => {
  const count = (kind: string) => snapshot.processors.filter((entry) => entry.processor.kind === kind).length

  const instruments = snapshot.processors.flatMap((entry) => (
    entry.processor.kind === "instrument" ? [entry.processor.params.kind] : []
  ))

  const actual = {
    audioTracks: snapshot.tracks.filter((track) => track.kind === "audio" && track.channelRole === "track").length,
    instrumentTracks: snapshot.tracks.filter((track) => track.kind === "instrument").length,
    effects: {
      compressor: count("compressor"),
      eq: count("eq"),
      reverb: count("reverb"),
      delay: count("delay"),
    },
    instruments: {
      synth: instruments.filter((kind) => kind === "synth").length,
      "drum-rack": instruments.filter((kind) => kind === "drum-rack").length,
      sampler: instruments.filter((kind) => kind === "sampler").length,
    },
  }

  if (JSON.stringify(actual) !== JSON.stringify(devicesExpectedCounts)) {
    throw new Error(`Devices fixture does not match its plan: ${JSON.stringify(actual)}`)
  }
}
