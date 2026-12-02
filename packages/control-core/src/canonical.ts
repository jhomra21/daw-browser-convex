const isCanonicalPrimitive = <Value>(
  value: Value,
): value is Value & (null | boolean | number | string | undefined) => (
  value === undefined
  || value === null
  || typeof value === 'boolean'
  || typeof value === 'number'
  || typeof value === 'string'
)

const isCanonicalObject = <Value>(value: Value): value is Value & object => (
  typeof value === 'object' && value !== null
)

export const canonical = <Value>(value: Value): string => {
  if (value === undefined) return 'undefined'

  if (value === null) return 'null'

  if (isCanonicalPrimitive(value)) return JSON.stringify(value)

  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`

  if (!isCanonicalObject(value)) throw new Error('Unsupported planner value.')

  return `{${Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
    .join(',')}}`
}

export const same = <Left, Right>(left: Left, right: Right) => canonical(left) === canonical(right)
