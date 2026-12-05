type TrackMixValues = Partial<{
  volume: number
  pan: number
  muted: boolean
  soloed: boolean
}>

type ResolveTrackMixViewInput = {
  canWriteSharedMix: boolean
  syncMix: boolean
  current?: TrackMixValues | null
  local?: TrackMixValues | null
  server?: TrackMixValues | null
  pendingShared?: TrackMixValues | null
}

type ResolvedTrackMixView = {
  volume: number | undefined
  pan: number | undefined
  muted: boolean
  soloed: boolean
}

const firstNumber = (values: Array<number | undefined>) => {
  for (const value of values) {
    if (value !== undefined) return value
  }

  return undefined
}

const firstBoolean = (values: Array<boolean | undefined>, fallback = false) => {
  for (const value of values) {
    if (value !== undefined) return value
  }

  return fallback
}

const resolveTrackMixFlag = (input: {
  canWriteSharedMix: boolean
  syncMix: boolean
  currentValue: boolean | undefined
  localValue: boolean | undefined
  serverValue: boolean | undefined
  pendingSharedValue: boolean | undefined
}) => {
  const {
    canWriteSharedMix,
    syncMix,
    currentValue,
    localValue,
    serverValue,
    pendingSharedValue,
  } = input

  if (canWriteSharedMix) {
    return firstBoolean([pendingSharedValue, serverValue, currentValue])
  }

  if (syncMix) {
    return firstBoolean([serverValue, currentValue, localValue])
  }

  return firstBoolean([localValue, currentValue, serverValue])
}

export function resolveTrackMixView(
  input: ResolveTrackMixViewInput,
): ResolvedTrackMixView {
  const current = input.current ?? {}
  const local = input.local ?? {}
  const server = input.server ?? {}
  const pendingShared = input.pendingShared ?? {}

  const volume = input.canWriteSharedMix
    ? firstNumber([pendingShared.volume, server.volume, current.volume])
    : input.syncMix
      ? firstNumber([server.volume, current.volume])
      : firstNumber([local.volume, server.volume, current.volume])

  const pan = input.canWriteSharedMix
    ? firstNumber([pendingShared.pan, server.pan, current.pan])
    : input.syncMix
      ? firstNumber([server.pan, current.pan])
      : firstNumber([local.pan, server.pan, current.pan])

  return {
    volume,
    pan,
    muted: resolveTrackMixFlag({
      canWriteSharedMix: input.canWriteSharedMix,
      syncMix: input.syncMix,
      currentValue: current.muted,
      localValue: local.muted,
      serverValue: server.muted,
      pendingSharedValue: pendingShared.muted,
    }),
    soloed: resolveTrackMixFlag({
      canWriteSharedMix: input.canWriteSharedMix,
      syncMix: input.syncMix,
      currentValue: current.soloed,
      localValue: local.soloed,
      serverValue: server.soloed,
      pendingSharedValue: pendingShared.soloed,
    }),
  }
}
