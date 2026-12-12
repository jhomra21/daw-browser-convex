import path from "node:path"
import { z } from "zod"
import { devicesArchiveName, devicesProjectName } from "../30-track/devices-spec"
import { thirtyTrackArchiveName, thirtyTrackProjectName } from "../30-track/spec"

export const root = path.resolve(import.meta.dir, "../../..")

export const fixtureNames = ["30-track", "devices"] as const

export type FixtureName = (typeof fixtureNames)[number]

// Track and clip counts the editor shows once the fixture is open.
export const fixtures: Readonly<Record<FixtureName, { archive: string; projectName: string; tracks: number; clips: number }>> = {
  "30-track": { archive: path.join(root, "tools/performance/fixtures", thirtyTrackArchiveName), projectName: thirtyTrackProjectName, tracks: 31, clips: 31 },
  devices: { archive: path.join(root, "tools/performance/fixtures", devicesArchiveName), projectName: devicesProjectName, tracks: 33, clips: 33 },
}

export const targets = ["web", "mac"] as const

export type Target = (typeof targets)[number]

export const argumentValue = (name: string, fallback: string) => {
  const index = Bun.argv.indexOf(name)

  return index === -1 ? fallback : (Bun.argv[index + 1] ?? fallback)
}

export const selectedFixtures = (): FixtureName[] => {
  const value = argumentValue("--fixture", "both")

  return value === "both" ? [...fixtureNames] : [z.enum(fixtureNames).parse(value)]
}

export const runResultSchema = z.object({
  target: z.enum(targets),
  fixture: z.enum(fixtureNames),
  kind: z.enum(["timing", "window", "heap"]),
  run: z.number().int().positive(),
  // Metrics of this run by name; every value is a finite number.
  metrics: z.record(z.string(), z.number().finite()),
  loadAverage1m: z.number().finite(),
  // Free-form evidence (marks, per-process tables, diagnostics) kept next to the numbers.
  detail: z.unknown(),
})

export type RunResult = z.infer<typeof runResultSchema>

// Which metrics decide pass/fail (owner decision 2026-12-11 and plan section 1.2). Everything else is reported only.
export const primaryMetrics: Readonly<Record<Target, readonly string[]>> = {
  web: ["openToReadyMs", "footprintPlayingRendererMb", "cpuPlayingRendererGpuPercent"],
  mac: ["openToReadyMs", "footprintPlayingTotalMb", "cpuPlayingTotalPercent"],
}

// Metrics that must be exactly zero in every run of a set.
export const zeroGates: Readonly<Record<Target, readonly string[]>> = {
  web: [],
  mac: ["deadlineMisses", "rejectedBlocks", "workletFaults"],
}

export const summaryFile = z.object({
  measuredAtEpochMs: z.number(),
  smoke: z.boolean(),
  commit: z.string(),
  machine: z.string(),
  fixtureSha256: z.record(z.string(), z.string()),
  sets: z.array(z.object({
    target: z.enum(targets),
    fixture: z.enum(fixtureNames),
    runs: z.number(),
    loadAverage1m: z.array(z.number()),
    metrics: z.record(z.string(), z.object({
      values: z.array(z.number()), median: z.number(), min: z.number(), max: z.number(), spread: z.number(), valid: z.boolean(),
    })),
    zeroGates: z.record(z.string(), z.number()),
    valid: z.boolean(),
  })),
})

export type SummaryFile = z.infer<typeof summaryFile>
