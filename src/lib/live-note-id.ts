// Live notes and arrangement notes share one note-id space on a host. An arrangement id is a 32-bit hash (plus a
// multiple of 2^32 for a native loop pass), so live ids count up from 2^52: a pass would need a million loops to reach them.
const liveNoteIdBase = 2 ** 52

export const liveNoteId = (sequence: number) => liveNoteIdBase + sequence
