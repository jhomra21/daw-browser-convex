#!/usr/bin/env bun
// Summarizes a .cpuprofile: self time by source area and by function, mapped through hidden sourcemaps in dist/client/assets.
// Usage: bun tools/performance/profile/analyze-cpu.ts <profile> [top=30] [assetsDir]
import path from "node:path"
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping"

const file = Bun.argv[2] ?? ""
const top = Number(Bun.argv[3] ?? "30")
const assets = Bun.argv[4] ?? path.resolve(import.meta.dir, "../../../dist/client/assets")
const profile = JSON.parse(await Bun.file(file).text())
const maps = new Map<string, TraceMap | null>()

const mapFor = async (script: string) => {
  if (!maps.has(script)) {
    const mapFile = Bun.file(path.join(assets, script + ".map"))
    maps.set(script, await mapFile.exists() ? new TraceMap(await mapFile.text()) : null)
  }

  return maps.get(script) ?? null
}

const selfMicros = new Map<number, number>()

for (let i = 0; i < profile.samples.length; i += 1) selfMicros.set(profile.samples[i], (selfMicros.get(profile.samples[i]) ?? 0) + profile.timeDeltas[i])

const total = [...selfMicros.values()].reduce((a, b) => a + b, 0)

const area = (source: string) => {
  const clean = source.replace(/^(\.\.\/)+/, "")
  const nm = /node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(clean)

  if (nm) return "npm:" + nm[1]
  const parts = clean.split("/")

  if (parts[0] === "packages") return "pkg:" + parts[1]

  if (parts[0] === "src") return "src/" + parts.slice(1, parts[1] === "lib" || parts[1] === "components" ? 3 : 2).join("/")

  return clean.split("/").slice(0, 2).join("/")
}

const byFunction = new Map<string, number>()
const byArea = new Map<string, number>()

for (const node of profile.nodes) {
  const micros = selfMicros.get(node.id) ?? 0

  if (!micros) continue
  const frame = node.callFrame
  const script = (frame.url ?? "").split("/").pop() ?? ""
  let label: string
  let areaName: string

  if (frame.functionName.startsWith("(") ) { label = frame.functionName; areaName = frame.functionName }
  else {
    const map = script ? await mapFor(script) : null
    const original = map && frame.lineNumber >= 0 ? originalPositionFor(map, { line: frame.lineNumber + 1, column: frame.columnNumber }) : null
    const source = original?.source ?? (script || "(native)")
    areaName = area(source)
    label = `${frame.functionName || "(anon)"} ${source.replace(/^(\.\.\/)+/, "")}:${original?.line ?? frame.lineNumber + 1}`
  }

  byFunction.set(label, (byFunction.get(label) ?? 0) + micros)
  byArea.set(areaName, (byArea.get(areaName) ?? 0) + micros)
}

// Inclusive time per function label (a label counts once per stack, so recursion is not double counted).
const nodeById = new Map<number, any>(profile.nodes.map((node: any) => [node.id, node]))
const labelOf = new Map<number, string>()

for (const node of profile.nodes) {
  const frame = node.callFrame
  const script = (frame.url ?? "").split("/").pop() ?? ""
  const map = script && frame.lineNumber >= 0 ? await mapFor(script) : null
  const original = map ? originalPositionFor(map, { line: frame.lineNumber + 1, column: frame.columnNumber }) : null
  labelOf.set(node.id, frame.functionName.startsWith("(") ? frame.functionName : `${frame.functionName || "(anon)"} ${(original?.source ?? script).replace(/^(\.\.\/)+/, "")}:${original?.line ?? frame.lineNumber + 1}`)
}

const total_ = new Map<number, number>()
const parentOf = new Map<number, number>()

for (const node of profile.nodes) for (const child of node.children ?? []) parentOf.set(child, node.id)

const inclusive = new Map<string, number>()

for (const [id, micros] of selfMicros) {
  const seenLabels = new Set<string>()

  for (let cursor: number | undefined = id; cursor !== undefined; cursor = parentOf.get(cursor)) {
    const label = labelOf.get(cursor)!

    if (seenLabels.has(label)) continue
    seenLabels.add(label)
    inclusive.set(label, (inclusive.get(label) ?? 0) + micros)
  }
}

void nodeById;

 void total_

const pct = (micros: number) => `${(100 * micros / total).toFixed(1).padStart(5)}%`
const ms = (micros: number) => `${(micros / 1000).toFixed(0).padStart(6)} ms`

console.log(`profile ${(total / 1e6).toFixed(1)} s sampled, ${profile.samples.length} samples`)

console.log("-- self time by area")

for (const [k, v] of [...byArea].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${pct(v)} ${ms(v)} ${k}`)

console.log("-- inclusive time by function (app/library frames, excluding (root)/(program)/(idle))")

for (const [k, v] of [...inclusive].filter(([k]) => !k.startsWith("(")).sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${pct(v)} ${ms(v)} ${k}`)

console.log("-- self time by function")

for (const [k, v] of [...byFunction].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`${pct(v)} ${ms(v)} ${k}`)
