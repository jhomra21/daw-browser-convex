// Fixture generators import this first so every generated id and timestamp is a counter, which makes the archive bytes
// reproducible. Only the generator page loads it.
let idCounter = 0
let clock = 1_700_000_000_000

Object.defineProperty(crypto, "randomUUID", {
  configurable: true,
  value: () => {
    idCounter += 1

    return `00000000-0000-4000-8000-${idCounter.toString(16).padStart(12, "0")}`
  },
})

Object.defineProperty(Date, "now", {
  configurable: true,
  value: () => {
    clock += 1

    return clock
  },
})
