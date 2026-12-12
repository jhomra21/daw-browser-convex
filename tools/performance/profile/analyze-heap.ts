#!/usr/bin/env bun
// Summarizes a V8 .heapsnapshot: shallow size by constructor and retained size of the biggest dominators.
// Usage: bun tools/performance/profile/analyze-heap.ts <snapshot> [top=25]
// Module marker: keeps top-level names such as `top` and `name` out of the global scope.
export {}

const file = Bun.argv[2] ?? ""
const top = Number(Bun.argv[3] ?? "25")
const snapshot = JSON.parse(await Bun.file(file).text())
const { meta } = snapshot.snapshot
const nodeFields: string[] = meta.node_fields
const edgeFields: string[] = meta.edge_fields
const nodeTypes: string[] = meta.node_types[0]
const edgeTypes: string[] = meta.edge_types[0]
const strings: string[] = snapshot.strings
const nodes: number[] = snapshot.nodes
const edges: number[] = snapshot.edges
const nf = nodeFields.length
const ef = edgeFields.length
const typeI = nodeFields.indexOf("type"), nameI = nodeFields.indexOf("name"), sizeI = nodeFields.indexOf("self_size"), ecI = nodeFields.indexOf("edge_count")
const etI = edgeFields.indexOf("type"), enI = edgeFields.indexOf("name_or_index"), toI = edgeFields.indexOf("to_node")
const count = nodes.length / nf

const firstEdge = new Uint32Array(count + 1)

for (let n = 0, e = 0; n < count; n += 1) { firstEdge[n] = e; e += nodes[n * nf + ecI]! }

firstEdge[count] = edges.length / ef

// Weak edges and shortcuts do not retain.
const retainingEdge = (type: string) => type !== "weak" && type !== "shortcut"

const succ = (n: number, visit: (to: number) => void) => {
  for (let e = firstEdge[n]!; e < firstEdge[n + 1]!; e += 1) {
    if (retainingEdge(edgeTypes[edges[e * ef + etI]!]!)) visit(edges[e * ef + toI]! / nf)
  }
}

// Reverse postorder from the root (node 0), iterative DFS.
const order: number[] = []
const seen = new Uint8Array(count)
const stack: number[] = [0]
const cursor = new Uint32Array(count)

seen[0] = 1

while (stack.length) {
  const n = stack[stack.length - 1]!
  const e = firstEdge[n]! + cursor[n]!

  if (e >= firstEdge[n + 1]!) { order.push(n); stack.pop(); continue }

  cursor[n] += 1

  if (!retainingEdge(edgeTypes[edges[e * ef + etI]!]!)) continue
  const to = edges[e * ef + toI]! / nf

  if (!seen[to]) { seen[to] = 1; stack.push(to) }
}

const rpo = order.reverse()
const rank = new Int32Array(count).fill(-1)

rpo.forEach((n, i) => { rank[n] = i })

const preds: number[][] = Array.from({ length: count }, () => [])

for (const n of rpo) succ(n, (to) => { if (rank[to]! >= 0) preds[to]!.push(n) })

const idom = new Int32Array(count).fill(-1)

idom[0] = 0

const intersect = (a: number, b: number) => {
  while (a !== b) {
    while (rank[a]! > rank[b]!) a = idom[a]!

    while (rank[b]! > rank[a]!) b = idom[b]!
  }

  return a
}

for (let changed = true; changed;) {
  changed = false

  for (const n of rpo) {
    if (n === 0) continue
    let next = -1

    for (const p of preds[n]!) {
      if (idom[p]! < 0) continue
      next = next < 0 ? p : intersect(next, p)
    }

    if (next !== idom[n]) { idom[n] = next; changed = true }
  }
}

const retained = new Float64Array(count)

for (let n = 0; n < count; n += 1) retained[n] = rank[n]! >= 0 ? nodes[n * nf + sizeI]! : 0

for (let i = rpo.length - 1; i > 0; i -= 1) { const n = rpo[i]!; retained[idom[n]!] += retained[n]! }

const name = (n: number) => strings[nodes[n * nf + nameI]!]!
const type = (n: number) => nodeTypes[nodes[n * nf + typeI]!]!
const mb = (bytes: number) => (bytes / 1048576).toFixed(2)
const byCtor = new Map<string, { n: number; self: number }>()
let total = 0

for (let n = 0; n < count; n += 1) {
  if (rank[n]! < 0) continue
  const key = type(n) === "object" || type(n) === "native" ? `${type(n)}:${name(n)}` : type(n) === "string" || type(n) === "concatenated string" || type(n) === "sliced string" ? "string" : `${type(n)}${["code", "hidden", "array", "closure", "number", "regexp", "symbol", "bigint"].includes(type(n)) ? "" : ":" + name(n)}`
  const entry = byCtor.get(key) ?? { n: 0, self: 0 }
  entry.n += 1; entry.self += nodes[n * nf + sizeI]!; total += nodes[n * nf + sizeI]!
  byCtor.set(key, entry)
}

console.log(`reachable total ${mb(total)} MB, nodes ${rpo.length}`)

console.log("-- shallow size by constructor/type")

for (const [key, v] of [...byCtor].sort((a, b) => b[1].self - a[1].self).slice(0, top)) console.log(`${mb(v.self).padStart(8)} MB ${String(v.n).padStart(8)} ${key}`)

console.log("-- biggest retained (dominator) objects")

const describeEdges = (n: number, depth: number, indent: string) => {
  for (let e = firstEdge[n]!; e < firstEdge[n + 1]!; e += 1) {
    const to = edges[e * ef + toI]! / nf
    const edgeType = edgeTypes[edges[e * ef + etI]!]!

    if (!retainingEdge(edgeType) || retained[to]! < 100_000 || idom[to] !== n) continue
    const label = ["element", "hidden"].includes(edgeType) ? edges[e * ef + enI] : strings[edges[e * ef + enI]!]
    console.log(`${indent}${edgeType} ${label} -> ${type(to)}:${name(to).slice(0, 80)} retained ${mb(retained[to]!)}`)

    if (depth > 0) describeEdges(to, depth - 1, indent + "  ")
  }
}

const inspectName = process.env.INSPECT

if (inspectName) {
  const match = [...rpo].filter((n) => name(n) === inspectName && type(n) === "object").sort((a, b) => retained[b]! - retained[a]!)[0]

  if (match !== undefined) {
    console.log(`-- inspect ${inspectName} retained ${mb(retained[match]!)}`)
    describeEdges(match, 3, "  ")
    // Chain walk: list handlers of the first reactions with source locations (snapshot.locations: object_index, script_id, line, column).
    const locationFields: string[] = meta.location_fields ?? []
    const locations: number[] = snapshot.locations ?? []
    const locationByNode = new Map<number, string>()

    for (let i = 0; i < locations.length; i += locationFields.length) {
      locationByNode.set(locations[i]! / nf, `${name(locations[i + 2]! / nf).split('/').pop()} ${locations[i + 3]! + 1}:${locations[i + 4]! + 1}`)
    }

    let reaction = [...Array(firstEdge[match + 1]! - firstEdge[match]!).keys()].map((i) => edges[(firstEdge[match]! + i) * ef + toI]! / nf).find((to) => name(to) === "system / PromiseReaction")

    for (let depth = 0; reaction !== undefined && depth < 3; depth += 1) {
      let nextReaction: number | undefined

      for (let e = firstEdge[reaction]!; e < firstEdge[reaction + 1]!; e += 1) {
        const to = edges[e * ef + toI]! / nf
        const label = edgeTypes[edges[e * ef + etI]!] === "internal" ? strings[edges[e * ef + enI]!] : edges[e * ef + enI]
        console.log(`  reaction[${depth}] ${label} -> ${type(to)}:${name(to).slice(0, 60)} ${locationByNode.get(to) ?? ""} ${retained[to]! > 1000 ? mb(retained[to]!) + "MB" : ""}`)

        if (name(to) === "system / PromiseReaction" && edgeTypes[edges[e * ef + etI]!] === "hidden") nextReaction = to
      }

      reaction = nextReaction
    }
  }
}

if (process.env.INSPECT_PATH) {
  // Dominator path (with the property/variable name of each edge) to the largest object of a constructor, e.g. INSPECT_PATH=Map.
  const target = [...rpo].filter((n) => name(n) === process.env.INSPECT_PATH && type(n) === "object").sort((a, b) => retained[b]! - retained[a]!)[0]
  const path: string[] = []

  for (let cursor = target; cursor !== undefined && cursor !== 0 && path.length < 25; cursor = idom[cursor]!) {
    const parent = idom[cursor]!
    let edgeLabel = "?"

    for (let e = firstEdge[parent]!; e < firstEdge[parent + 1]!; e += 1) {
      if (edges[e * ef + toI]! / nf === cursor) { const t = edgeTypes[edges[e * ef + etI]!]!; edgeLabel = t === "element" || t === "hidden" ? `[${edges[e * ef + enI]}]` : strings[edges[e * ef + enI]!]!; break }
    }

    path.push(`${edgeLabel} -> ${type(cursor)}:${name(cursor).slice(0, 50)} (${mb(retained[cursor]!)} MB)`)
  }

  console.log("-- dominator path (leaf first)");

 for (const line of path) console.log("  " + line)
}

if (process.env.INSPECT_BUFFERS) {
  // Largest array-buffer backing stores with the owner chain that retains them (nearest named JS owners first).
  const sizeByStore = [...rpo].filter((n) => name(n) === "system / JSArrayBufferData").sort((a, b) => nodes[b * nf + sizeI]! - nodes[a * nf + sizeI]!)
  const buckets = new Map<string, { n: number; bytes: number }>()

  for (const store of sizeByStore) {
    const chain: string[] = []

    for (let cursor = idom[store]!, hops = 0; cursor !== 0 && hops < 14; cursor = idom[cursor]!, hops += 1) {
      const label = name(cursor)

      if (type(cursor) === "object" && label !== "Object" && label !== "Array" && !label.startsWith("system")) chain.push(label)
      else if (type(cursor) === "native" && !label.startsWith("system") && !label.startsWith("blink::Heap")) chain.push("native:" + label)

      if (chain.length >= 3) break
    }

    const key = chain.join(" < ") || "(unowned)"
    const entry = buckets.get(key) ?? { n: 0, bytes: 0 }
    entry.n += 1; entry.bytes += nodes[store * nf + sizeI]!
    buckets.set(key, entry)
  }

  console.log("-- array buffer backing stores by owner chain")

  for (const [key, v] of [...buckets].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 14)) console.log(`${mb(v.bytes).padStart(8)} MB ${String(v.n).padStart(5)} ${key}`)
}

const ids = [...rpo].filter((n) => n !== 0).sort((a, b) => retained[b]! - retained[a]!).slice(0, top)

for (const n of ids) console.log(`${mb(retained[n]!).padStart(8)} MB  ${type(n)}:${name(n).slice(0, 90)}  (shallow ${mb(nodes[n * nf + sizeI]!)}, dominator ${type(idom[n]!)}:${name(idom[n]!).slice(0, 40)})`)
