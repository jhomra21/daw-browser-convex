// The sentences a user may read when the audio engine stops. Each names what stopped and what to do. The engine's own
// message (ids, stages, exception text) is logged, never shown.
export const playbackStoppedText = 'Playback stopped: the audio engine ran into a problem. Press Play to try again.'

export const engineDisconnectedText = 'Playback stopped: the audio engine was disconnected. Press Play to start it again.'

export const sampleMemoryText = 'Playback stopped: the samples in this project need more memory than is available. Remove unused samples and press Play.'

export const editNotAppliedText = 'Your last edit is not playing yet. Press Play again to hear it.'

// An attempt that a newer one, a Pause or a project switch replaced ends with an abort. That is the user's own action, not a fault.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a caught value is unknown by construction; this is where it is read
export const isPlaybackCancellation = (error: unknown, signal?: AbortSignal) =>
  signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')

// The sentence the user reads for what the engine reported. The caller logs the report itself.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- a caught value is unknown by construction; this is where it is read
export const plainEngineFaultText = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)

  return /byte aggregate limit|sample memory policy/.test(message) ? sampleMemoryText : playbackStoppedText
}
