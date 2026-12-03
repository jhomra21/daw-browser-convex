import { AudioSample, AudioSampleSource, BufferTarget, Output, WavOutputFormat } from 'mediabunny'

/** A 32-bit float stereo WAV written by MediaBunny, the writer a freeze render uses. Frame values are a deterministic ramp so two calls with the same inputs give the same bytes. */
export const createFloat32WavFile = async (input: { name: string; sampleRate?: number; channelCount?: number; frames: number; seed?: number }) => {
  const sampleRate = input.sampleRate ?? 48_000
  const channelCount = input.channelCount ?? 2
  const seed = input.seed ?? 0
  const target = new BufferTarget()
  const output = new Output({ format: new WavOutputFormat(), target })
  const source = new AudioSampleSource({ codec: 'pcm-f32' })

  output.addAudioTrack(source)
  await output.start()

  const samples = new Float32Array(input.frames * channelCount)

  for (let frame = 0; frame < input.frames; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      samples[frame * channelCount + channel] = Math.sin((frame + seed) * 0.01 * (channel + 1)) * 0.5
    }
  }

  const sample = new AudioSample({
    format: 'f32',
    sampleRate,
    numberOfChannels: channelCount,
    timestamp: 0,
    data: samples,
  })

  await source.add(sample)
  sample.close()
  await output.finalize()

  if (!target.buffer) throw new Error('WAV writer produced no bytes.')

  return new File([target.buffer], input.name, { type: 'audio/wav' })
}
