import { $ } from "bun"

const units = new Map([["B", 1], ["KB", 1024], ["MB", 1024 ** 2], ["GB", 1024 ** 3]])

// `footprint` prints macOS phys_footprint, the number Activity Monitor calls Memory; ps RSS counts shared pages repeatedly.
export const parseFootprintBytes = (output: string) => {
  const match = /Footprint:\s+([\d.]+)\s+([KMG]?B)\b/.exec(output)
  const unit = match?.[2] === undefined ? undefined : units.get(match[2])

  return match?.[1] === undefined || unit === undefined ? null : Number(match[1]) * unit
}

export const readFootprintBytes = async (pid: number) => (
  parseFootprintBytes(await $`footprint -p ${pid}`.nothrow().quiet().text())
)
