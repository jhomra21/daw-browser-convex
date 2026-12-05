export const getNativePanGains = (pan: number) => {
  const boundedPan = Number.isFinite(pan) ? Math.max(-1, Math.min(1, pan)) : 0

  if (boundedPan === 0) return { left: 1, right: 1 }

  const angle = (boundedPan + 1) * Math.PI / 4

  return {
    left: Math.cos(angle) * Math.SQRT2,
    right: Math.sin(angle) * Math.SQRT2,
  }
}
