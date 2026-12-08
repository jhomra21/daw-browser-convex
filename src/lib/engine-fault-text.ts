// The sentences a user may read when the audio engine stops. Each names what stopped and what to do. The engine's own
// message (ids, stages, exception text) is logged, never shown.
export const playbackStoppedText = 'Playback stopped: the audio engine ran into a problem. Press Play to try again.'

export const engineDisconnectedText = 'Playback stopped: the audio engine was disconnected. Press Play to start it again.'

export const sampleMemoryText = 'Playback stopped: the samples in this project need more memory than is available. Remove unused samples and press Play.'
