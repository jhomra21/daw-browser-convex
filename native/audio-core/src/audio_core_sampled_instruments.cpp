#include "audio_core_internal.h"
#include "audio_core_instrument_helpers.h"
#include "dsp/numeric_safety.h"

namespace {

double sample_voice_increment(
  const Core &core, const AssetSlot &asset, uint32_t note, const daw_audio_sample_zone &zone) {
  const float cents = (static_cast<float>(note) - static_cast<float>(zone.root_note)) * 100.0F + zone.tune_cents;
  return std::pow(2.0, cents / 1200.0) * static_cast<double>(asset.sample_rate_hz) / core.config.sample_rate_hz;
}

// Re-derives what a voice took from its zone when the zone no longer says the same:
// a swapped asset or a tuning edit changes the step (the playhead stays where it
// is), and a start edit moves the playhead by the same distance as the start, so the
// note plays on from the same offset into the sample.
void follow_sample_zone(
  const Core &core, SampleVoice &voice, const daw_audio_sample_zone &zone, const AssetSlot &asset) {
  if (voice.asset != zone.asset || voice.root_note != zone.root_note || voice.tune_cents != zone.tune_cents) {
    voice.asset = zone.asset;
    voice.root_note = zone.root_note;
    voice.tune_cents = zone.tune_cents;
    voice.increment = sample_voice_increment(core, asset, voice.note, zone);
  }
  if (voice.start_frame != zone.start_frame) {
    if (!voice.reverse) voice.position += static_cast<double>(zone.start_frame) - static_cast<double>(voice.start_frame);
    voice.start_frame = zone.start_frame;
  }
}

// A voice ends: its slot is free, and the grains it started (its level has already taken them to zero) go with it.
void end_granular_voice(InstrumentNodeState &instrument, uint32_t index) {
  for (GranularGrain &grain : instrument.grains) {
    if (grain.active && grain.voice == index) grain = {};
  }
  instrument.granular_voices[index] = {};
}

// A head past either end of the source folds back from it and turns round, so a grain that crosses the end plays on through its whole
// window instead of stopping, and one that starts past it starts inside.
void fold_head(double &cursor, double &step, double last) {
  if (cursor >= 0.0 && cursor <= last) return;
  if (last <= 0.0) {
    cursor = 0.0;
    return;
  }
  const double turns = std::floor(cursor / last);
  const double within = cursor - turns * last;
  if (std::fmod(turns, 2.0) == 0.0) {
    cursor = within;
  } else {
    cursor = last - within;
    step = -step;
  }
}

// A head that reads faster than the source (a pitch up, or a source above the core's rate) folds the source content above half the
// output rate / step back below it. Up to a step of 7/6 the fold lands above 20 kHz, out of the audible band, and the Hermite reads on.
// Past it the head is band-limited first: a windowed sinc stretched by the step so its cutoff sits at half the output rate and nothing
// above it folds (it stretches up to four times, two octaves; past that the cutoff stays there). Taps off the source read the folded frame.
constexpr double kBandLimitedStep = 7.0 / 6.0;
// A kernel index is kept in 1/65536 of a table entry: a tap's entry and the weight between two entries come from integer shifts, and
// no float is converted to an integer per tap.
constexpr uint32_t kIndexBits = 16;

GranularBandLimit band_limit_of(const dsp::GranularBandLimitKernel &kernel, double step) {
  const double speed = std::fabs(step);
  if (speed <= kBandLimitedStep) return {};
  const float stretch = static_cast<float>(std::min(speed, static_cast<double>(dsp::kSincMaxStretch)));
  const float index_scale = static_cast<float>(dsp::kSincPhases << kIndexBits) / stretch;
  return {static_cast<int32_t>(std::ceil(static_cast<float>(kernel.half_width) * stretch)), index_scale, static_cast<uint32_t>(index_scale)};
}

// How far Spread moves the playback of the left and right grain (cents each way, and the part of a grain's source length they start
// apart by).
constexpr double kGranularSpreadDetuneCents = 12.0;
constexpr double kGranularSpreadDesync = 0.5;

// The next grain of a voice's cloud, or false when every slot below the cap is busy (the voice's onset then stays due: see
// render_granular_instrument_frame). A note off the zone's root plays Key times that distance higher or lower. It starts at the Position, the scan's offset and the Spray, folded into the source. A
// stereo source is balanced and a mono one panned at constant power, by a pan that Spread scatters; Spread also detunes the right
// head against the left and starts it apart.
bool spawn_granular_grain(const Core &core, InstrumentNodeState &instrument, const AssetSlot &asset, uint32_t voice_index) {
  const daw_audio_granular_state &state = instrument.applied.granular;
  GranularGrain *grain = nullptr;
  for (uint32_t index = 0; index < state.max_grains; ++index) {
    if (!instrument.grains[index].active) {
      grain = &instrument.grains[index];
      break;
    }
  }
  if (asset.frame_count == 0) return true;
  if (grain == nullptr) return false;
  const GranularVoice &voice = instrument.granular_voices[voice_index];
  const double last = static_cast<double>(asset.frame_count - 1);
  if (state.freeze != 0 && instrument.granular_frozen_position < 0.0F) instrument.granular_frozen_position = state.position;
  const float position = state.freeze != 0 ? instrument.granular_frozen_position : state.position;
  const double spray = state.freeze != 0 ? 0.0
    : (next_granular_random(instrument) * 2.0 - 1.0) * static_cast<double>(state.spray) * asset.sample_rate_hz;
  const bool reverse = next_granular_random(instrument) < state.reverse_probability;
  const float pan = (next_granular_random(instrument) * 2.0F - 1.0F) * state.stereo_spread;
  const double detune_cents = (next_granular_random(instrument) * 2.0 - 1.0) * state.stereo_spread * kGranularSpreadDetuneCents;
  const double desync = (next_granular_random(instrument) * 2.0 - 1.0) * state.stereo_spread * kGranularSpreadDesync;
  double scan = 0.0;
  if (state.scan != 0 && state.freeze == 0) {
    const double distance = static_cast<double>(state.scan_distance) * last;
    scan = distance <= 0.0 ? 0.0 : state.scan_loop != 0 ? std::fmod(voice.scan_frames, distance) : std::fmin(voice.scan_frames, distance);
  }
  const float key_semitones = (static_cast<float>(voice.note) - static_cast<float>(state.root_note)) * state.key_follow;
  const double rate = std::exp2(static_cast<double>(state.pitch_semitones + key_semitones) / 12.0)
    * static_cast<double>(asset.sample_rate_hz) / core.config.sample_rate_hz;
  const uint32_t length = std::max(1U, static_cast<uint32_t>(std::lround(state.grain_size_ms * 0.001F * core.config.sample_rate_hz)));
  const double signed_rate = reverse ? -rate : rate;
  const double start = static_cast<double>(position) * last + scan + spray;
  *grain = {
    .cursor = {start, start + desync * length * rate},
    .step = {signed_rate * std::exp2(-detune_cents / 1200.0), signed_rate * std::exp2(detune_cents / 1200.0)},
    .age = 0,
    .length = length,
    .voice = voice_index,
    .window_step = static_cast<float>(dsp::kGranularWindowSize) / static_cast<float>(std::max(1U, length - 1)),
    .window_row = dsp::granular_shape_row(state.shape),
    .gain_left = asset.channel_count > 1 ? std::fmin(1.0F, 1.0F - pan) : std::sqrt((1.0F - pan) * 0.5F),
    .gain_right = asset.channel_count > 1 ? std::fmin(1.0F, 1.0F + pan) : std::sqrt((1.0F + pan) * 0.5F),
    .split = state.stereo_spread > 0.0F,
    .active = true,
  };
  for (size_t head = 0; head < grain->cursor.size(); ++head) {
    fold_head(grain->cursor[head], grain->step[head], last);
    if (state.hi_quality != 0) grain->band[head] = band_limit_of(core.sinc_kernels.granular, grain->step[head]);
  }
  return true;
}

// The planes a grain reads, with what a read needs to stay inside them.
struct GrainSource {
  std::array<const float *, 2> planes;  // a mono source reads its one plane for both channels
  uint32_t channels;
  int64_t last;
  const dsp::GranularBandLimitKernel *kernel;
};

// 4-point, 3rd-order Hermite (Niemitalo, "Polynomial Interpolators for High-Quality Resampling", the x-form of the Catmull-Rom spline)
// at `cursor`, the neighbours of an end frame clamped to it.
float read_hermite(const float *plane, double cursor, int64_t last) {
  const int64_t base = static_cast<int64_t>(cursor);
  const float fraction = static_cast<float>(cursor - static_cast<double>(base));
  float before;
  float now;
  float next;
  float after;
  if (base >= 1 && base + 2 <= last) {
    before = plane[base - 1];
    now = plane[base];
    next = plane[base + 1];
    after = plane[base + 2];
  } else {
    const auto at = [plane, last](int64_t frame) { return plane[std::max<int64_t>(0, std::min(last, frame))]; };
    before = at(base - 1);
    now = at(base);
    next = at(base + 1);
    after = at(base + 2);
  }
  const float slope = 0.5F * (next - before);
  const float curve = before - 2.5F * now + 2.0F * next - 0.5F * after;
  const float cubic = 0.5F * (after - before) + 1.5F * (now - next);
  return ((cubic * fraction + curve) * fraction + slope) * fraction + now;
}

// The frame a tap off the source reads: the source reflected about its first and last frames, as fold_head folds a head.
int64_t folded_frame(int64_t frame, int64_t last) {
  if (last <= 0) return 0;
  const int64_t within = ((frame % (2 * last)) + 2 * last) % (2 * last);
  return within <= last ? within : 2 * last - within;
}

// What the taps of a head have summed: the weights, and the weighted frames of each plane.
struct TapSums {
  float weights = 0.0F;
  float left = 0.0F;
  float right = 0.0F;
};

// The taps run outward from the position on both sides: the ones at and before `centre` (a frame each tap further back) and the ones
// after it. The kernel index of a tap starts at `index` and grows by the band limit's step per tap. Both sides run `reach` taps and
// advance together, so their sums do not wait on one another. A tap off the source (a frame before 0 or past `last`) reads the frame the
// head's own fold would (fold_head), so a head that turns round at an end keeps its level.
template <bool Checked, bool Stereo>
struct Taps {
  const float *table;
  const float *left_plane;
  const float *right_plane;
  int64_t last;

  void add(TapSums &sums, int64_t frame, uint32_t index) const {
    const uint32_t entry = index >> kIndexBits;
    const float *const pair = table + 2 * entry;
    const float weight = pair[0] + pair[1] * static_cast<float>(index & ((1U << kIndexBits) - 1));
    sums.weights += weight;
    if (Checked) frame = folded_frame(frame, last);
    sums.left += weight * left_plane[frame];
    if (Stereo) sums.right += weight * right_plane[frame];
  }

  TapSums sum(int64_t centre, const GranularBandLimit &band, uint32_t before_index, uint32_t after_index) const {
    TapSums before;
    TapSums after;
    for (int32_t tap = 0; tap < band.reach; ++tap, before_index += band.index_step, after_index += band.index_step) {
      add(before, centre - tap, before_index);
      add(after, centre + 1 + tap, after_index);
    }
    return {before.weights + after.weights, before.left + after.left, before.right + after.right};
  }
};

// The head at `cursor` of two planes (one plane twice for a mono read), through the kernel stretched to its band limit. Every weight
// counts toward the level, and a tap off the source reads its folded frame, so a head near an end keeps its level.
void read_band_limited(
  const dsp::GranularBandLimitKernel &kernel, const float *left_plane, const float *right_plane, double cursor, const GranularBandLimit &band, int64_t last,
  float *pair) {
  const int64_t centre = static_cast<int64_t>(cursor);
  const float fraction = static_cast<float>(cursor - static_cast<double>(centre));
  // The tap at the centre frame sits `fraction` frames from the position, the one after it `1 - fraction`.
  const uint32_t before_index = static_cast<uint32_t>(fraction * band.index_scale);
  const uint32_t after_index = static_cast<uint32_t>((1.0F - fraction) * band.index_scale);
  const bool inside = centre - band.reach + 1 >= 0 && centre + band.reach <= last;
  const auto sum = [&](const auto &taps) { return taps.sum(centre, band, before_index, after_index); };
  const bool stereo = left_plane != right_plane;
  const TapSums sums = inside
    ? (stereo ? sum(Taps<false, true>{kernel.pairs, left_plane, right_plane, last}) : sum(Taps<false, false>{kernel.pairs, left_plane, right_plane, last}))
    : (stereo ? sum(Taps<true, true>{kernel.pairs, left_plane, right_plane, last}) : sum(Taps<true, false>{kernel.pairs, left_plane, right_plane, last}));
  const float scale_back = sums.weights > 1e-6F ? 1.0F / sums.weights : 0.0F;
  pair[0] = sums.left * scale_back;
  pair[1] = stereo ? sums.right * scale_back : pair[0];
}

void read_grain(const GrainSource &source, const GranularGrain &grain, float *output) {
  const float *const left_plane = source.planes[0];
  const float *const right_plane = source.channels > 1 ? source.planes[1] : left_plane;
  float pair[2];
  if (grain.split) {
    for (uint32_t channel = 0; channel < 2; ++channel) {
      const float *const plane = source.planes[channel];
      if (grain.band[channel].reach > 0) {
        read_band_limited(*source.kernel, plane, plane, grain.cursor[channel], grain.band[channel], source.last, pair);
        output[channel] = pair[0];
      } else {
        output[channel] = read_hermite(plane, grain.cursor[channel], source.last);
      }
    }
    return;
  }
  if (grain.band[0].reach > 0) {
    read_band_limited(*source.kernel, left_plane, right_plane, grain.cursor[0], grain.band[0], source.last, output);
    return;
  }
  output[0] = read_hermite(left_plane, grain.cursor[0], source.last);
  output[1] = source.channels > 1 ? read_hermite(right_plane, grain.cursor[0], source.last) : output[0];
}
}  // namespace

namespace daw::audio_core_internal {

void render_sample_instrument_frame(
  Core &core,
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  float *left_output,
  float *right_output) {
  float left = 0.0F;
  float right = 0.0F;
  const daw_audio_sampler_state &state = instrument.applied.sampler;
  const uint32_t sample_rate_hz = core.config.sample_rate_hz;
  const EnvelopeFrames filter_frames = envelope_frames(state.filter_attack_ms, state.filter_decay_ms, state.filter_release_ms, sample_rate_hz);
  const bool pitch_modulated = state.lfo_enabled != 0 && state.lfo_pitch_cents != 0.0F;
  const dsp::SincKernel *kernel = state.interpolation == DAW_AUDIO_SAMPLE_INTERPOLATION_GOOD ? &core.sinc_kernels.good
    : state.interpolation == DAW_AUDIO_SAMPLE_INTERPOLATION_BEST ? &core.sinc_kernels.best : nullptr;
  // A flat filter is skipped: a low-pass at or above the audible band with no resonant peak, no envelope or LFO moving its cutoff.
  const bool filter_flat = state.filter_enabled == 0
    || (state.filter_mode == DAW_AUDIO_SYNTH_FILTER_MODE_LOWPASS && state.filter_cutoff_hz >= kFlatFilterCutoffHz && state.filter_resonance <= kFlatFilterMaxQ && state.filter_envelope_amount == 0.0F
      && (state.lfo_enabled == 0 || state.lfo_filter_hz == 0.0F));
  const dsp::SvfMode filter_mode = synth_filter_mode(state.filter_mode);
  const float highest_cutoff_hz = static_cast<float>(sample_rate_hz) * 0.45F;
  const auto render_voice = [&](SampleVoice &voice) {
    const daw_audio_sample_zone &zone = instrument.applied.zones[voice.zone];
    const bool pad = zone.ahd != 0;
    const float release_ms = voice.forced_release_ms > 0.0F ? voice.forced_release_ms : state.amp_release_ms;
    voice.amp_level = envelope_step(voice.amp_level, &voice.amp_stage, &voice.amp_release_level, voice.released,
      pad ? envelope_frames(zone.attack_ms, 0.0F, release_ms, sample_rate_hz) : envelope_frames(state.amp_attack_ms, state.amp_decay_ms, release_ms, sample_rate_hz),
      pad ? 1.0F : instrument.sampler.amp_sustain);
    voice.filter_level = envelope_step(voice.filter_level, &voice.filter_stage, &voice.filter_release_level, voice.released, filter_frames, instrument.sampler.filter_sustain);
    AssetSlot *asset = find_asset(&core, zone.asset);
    if (asset == nullptr || (voice.amp_level <= 0.0F && voice.released)) {
      voice = {};
      return;
    }
    if (pad && voice.amp_stage == 2) {
      // The attack is over: the pad holds, then its level falls linearly to silence over Decay and the voice ends.
      if (voice.hold_left > 0.0F) {
        voice.hold_left -= 1.0F;
      } else {
        voice.pad_level -= 1.0F / std::fmax(1.0F, zone.decay_ms * static_cast<float>(sample_rate_hz) / 1000.0F);
        if (voice.pad_level <= 0.0F) {
          voice = {};
          return;
        }
      }
    }
    follow_sample_zone(core, voice, zone, *asset);
    const bool one_shot = zone.playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT;
    const double loop_start = static_cast<double>(zone.loop_start_frame);
    const double loop_end = static_cast<double>(zone.loop_end_frame);
    const double fade_frames = zone.playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_CROSSFADE_LOOP ? static_cast<double>(zone.crossfade_frame_count) : 0.0;
    if (one_shot ? (voice.reverse ? voice.position < static_cast<double>(zone.start_frame) : voice.position >= static_cast<double>(zone.end_frame)) : voice.position >= loop_end) {
      if (one_shot) {
        voice = {};
        return;
      }
      // A crossfade loop has already played loop_start + fade_frames as the last of its fade, so each pass after the first starts there.
      const double cycle_start = loop_start + fade_frames;
      voice.position = cycle_start + std::fmod(voice.position - cycle_start, loop_end - cycle_start);
      voice.wrapped = true;
    }
    voice.lfo_phase += state.lfo_rate_hz / static_cast<float>(sample_rate_hz);
    voice.lfo_phase -= std::floor(voice.lfo_phase);
    const float lfo = state.lfo_enabled == 0 ? 0.0F : std::sin(6.2831853071795864769F * voice.lfo_phase);
    const double increment = pitch_modulated
      ? voice.increment * std::pow(2.0, static_cast<double>(lfo * state.lfo_pitch_cents) / 1200.0)
      : voice.increment;
    // The frame after the last loop frame is the loop start, so interpolation never reads past the loop.
    const auto sample_at = [&core, asset, one_shot, loop_start, loop_end](double position, uint32_t channel) {
      if (one_shot) return asset_sample(core, *asset, nullptr, position, channel);
      const double frame = std::floor(position);
      const double next = frame + 1.0 < loop_end ? frame + 1.0 : loop_start;
      const float first = asset_sample(core, *asset, nullptr, frame, channel);
      return first + (asset_sample(core, *asset, nullptr, next, channel) - first) * static_cast<float>(position - frame);
    };
    const uint32_t right_channel = asset->channel_count > 1 ? 1 : 0;
    const float *const planes[2]{asset->planes[0], asset->planes[right_channel]};
    const dsp::SincRegion region{
      .start = zone.start_frame, .end = zone.end_frame, .loop_start = zone.loop_start_frame, .loop_end = zone.loop_end_frame,
      .loops = !one_shot, .wrapped = voice.wrapped};
    // `second` is the read of the audio the crossfade brings in from the loop start, which is what the voice plays on from after the wrap.
    const auto read = [&](double position, bool second, float *pair) {
      if (kernel != nullptr) {
        dsp::SincRegion read_region = region;
        read_region.wrapped = region.wrapped || second;
        dsp::read_sinc(*kernel, planes, asset->channel_count > 1 ? 2 : 1, position, increment, read_region, pair);
      } else if (second) {
        pair[0] = asset_sample(core, *asset, nullptr, position, 0);
        pair[1] = asset_sample(core, *asset, nullptr, position, right_channel);
      } else {
        pair[0] = sample_at(position, 0);
        pair[1] = sample_at(position, right_channel);
      }
    };
    float pair[2];
    read(voice.position, false, pair);
    float sample_left = pair[0];
    float sample_right = pair[1];
    if (fade_frames > 0.0 && voice.position >= loop_end - fade_frames) {
      // Constant power, Ableton's default: the tail fades out as the audio from the loop start fades in.
      const double into_fade = voice.position - (loop_end - fade_frames);
      const double angle = 1.5707963267948966192 * into_fade / fade_frames;
      read(loop_start + into_fade, true, pair);
      sample_left = sample_left * static_cast<float>(std::cos(angle)) + pair[0] * static_cast<float>(std::sin(angle));
      sample_right = sample_right * static_cast<float>(std::cos(angle)) + pair[1] * static_cast<float>(std::sin(angle));
    }
    float filtered_left = sample_left;
    float filtered_right = sample_right;
    if (filter_flat) {
      voice.filter_active = false;
    } else {
      if (!voice.filter_active) {
        // Switched in under a sounding signal (or at the first frame): start from it, not from silence.
        voice.filter_active = true;
        voice.filter_countdown = 0;
        voice.filter[0].settle(sample_left);
        voice.filter[1].settle(sample_right);
      }
      if (voice.filter_countdown == 0) {
        voice.filter_countdown = kFilterControlInterval;
        const float cutoff = std::fmax(20.0F, std::fmin(
          state.filter_cutoff_hz + state.filter_envelope_amount * 20000.0F * voice.filter_level + lfo * state.lfo_filter_hz, highest_cutoff_hz));
        voice.filter_design = dsp::designSvf(filter_mode, cutoff, sample_rate_hz, state.filter_resonance);
      }
      --voice.filter_countdown;
      // The filter resets itself on a non-finite output, which is dropped as silence.
      filtered_left = static_cast<float>(voice.filter[0].process(sample_left, voice.filter_design));
      filtered_right = static_cast<float>(voice.filter[1].process(sample_right, voice.filter_design));
    }
    // A one-shot ends in a short fade, so a region that stops off zero does not click.
    const double to_region_end = voice.reverse ? voice.position - static_cast<double>(zone.start_frame) : static_cast<double>(zone.end_frame) - voice.position;
    const float end_fade = one_shot ? static_cast<float>(std::fmin(1.0, to_region_end / (kSampleEndFadeFrames * increment))) : 1.0F;
    const float gain = zone.gain * instrument.applied_output.gain * (zone.velocity_floor + (1.0F - zone.velocity_floor) * voice.velocity) * voice.amp_level * voice.pad_level
      * voice.fade_gain * end_fade * std::fmax(0.0F, 1.0F - lfo * state.lfo_amplitude);
    const PanGains &pan = equal_power_pan(
      voice.pan_gains, std::fmax(-1.0F, std::fmin(1.0F, zone.pan + instrument.applied_output.pan + lfo * state.lfo_pan)));
    left += filtered_left * gain * pan.left;
    right += filtered_right * gain * pan.right;
    voice.position += voice.reverse ? -increment : increment;
  };
  for (uint32_t index = 0; index < descriptor.voice_capacity; ++index) {
    if (instrument.sample_voices[index].active) render_voice(instrument.sample_voices[index]);
  }
  const float fade_step = 1.0F / std::fmax(1.0F, static_cast<float>(sample_rate_hz) * kVoiceStealFadeMilliseconds / 1000.0F);
  for (SampleVoice &voice : instrument.dying_sample_voices) {
    if (!voice.active) continue;
    voice.fade_gain -= fade_step;
    if (voice.fade_gain <= 0.0F) voice = {};
    else render_voice(voice);
  }
  *left_output = std::isfinite(left) ? left : 0.0F;
  *right_output = std::isfinite(right) ? right : 0.0F;
}

// The grain level that holds the output near the level of the source however grains overlap: the power of the cloud is its
// overlap (grains sounding at once, up to the cap) times the power of one window, and the sum is scaled by
// 1 / sqrt(2 * max(power, kGranularMinimumCloudPower)). A sparse cloud (a lone grain at 2 Hz) is quieter than the source by design,
// and a grain must never play louder than the source, so the floor of 0.5 keeps that gain at 1 (0 dB) at most: boosting a
// sparse cloud would clip a loud sample.
constexpr float kGranularMinimumCloudPower = 0.5F;
// The shortest period a jittered onset may draw, in periods of the density.
constexpr float kGranularMinimumPeriod = 0.02F;
constexpr float kDecibelsToOctaves = 0.16609640474F;

void render_granular_instrument_frame(
  Core &core,
  InstrumentNodeState &instrument,
  float *left_output,
  float *right_output) {
  const daw_audio_granular_state &state = instrument.applied.granular;
  // Unfreezing forgets the latched position, so freezing again latches where the position is then.
  if (state.freeze == 0) instrument.granular_frozen_position = -1.0F;
  *left_output = 0.0F;
  *right_output = 0.0F;
  AssetSlot *asset = find_asset(&core, state.asset);
  if (asset == nullptr) return;
  const EnvelopeFrames envelope = envelope_frames(state.amp_attack_ms, state.amp_decay_ms, state.amp_release_ms, core.config.sample_rate_hz);
  const double onset_advance = static_cast<double>(state.density_hz) / core.config.sample_rate_hz;
  const double scan_advance = state.scan != 0
    ? static_cast<double>(state.scan_speed) * asset->sample_rate_hz / core.config.sample_rate_hz : 0.0;
  std::array<float, kMaximumInstrumentVoices> voice_gain{};
  // The voices whose next onset is due, to share the pool's free slots between them (see below).
  std::array<uint32_t, kMaximumInstrumentVoices> due{};
  uint32_t due_count = 0;
  float gain_power = 0.0F;
  float gain_peak = 0.0F;
  bool sounding = false;
  for (uint32_t index = 0; index < voice_gain.size(); ++index) {
    GranularVoice &voice = instrument.granular_voices[index];
    if (!voice.active) continue;
    const EnvelopeFrames voice_envelope = voice.forced_release_ms > 0.0F
      ? envelope_frames(state.amp_attack_ms, state.amp_decay_ms, voice.forced_release_ms, core.config.sample_rate_hz) : envelope;
    voice.amp_level = envelope_step(voice.amp_level, &voice.amp_stage, &voice.amp_release_level, voice.released, voice_envelope, instrument.granular.amp_sustain);
    if (voice.released && voice.amp_level <= 0.0F) {
      end_granular_voice(instrument, index);
      continue;
    }
    sounding = true;
    voice_gain[index] = voice.amp_level * (1.0F - state.velocity_to_volume + state.velocity_to_volume * voice.velocity);
    gain_power += voice_gain[index] * voice_gain[index];
    gain_peak = std::fmax(gain_peak, voice_gain[index]);
    // The density is read every frame, so a change moves the next onset at once; the threshold is the period the jitter drew for it.
    voice.onset_phase += onset_advance;
    if (voice.onset_phase >= voice.onset_threshold) due[due_count++] = index;
  }
  if (!sounding) return;
  // Every voice draws its grains from the one pool. A due onset that finds no free slot stays due, and the free slots go to the
  // voices that have waited longest, so a full pool is shared between the notes of a chord instead of going to the first.
  for (uint32_t at = 1; at < due_count; ++at) {
    const uint32_t moving = due[at];
    const double lateness = instrument.granular_voices[moving].onset_phase - instrument.granular_voices[moving].onset_threshold;
    uint32_t to = at;
    while (to > 0 && instrument.granular_voices[due[to - 1]].onset_phase - instrument.granular_voices[due[to - 1]].onset_threshold < lateness) {
      due[to] = due[to - 1];
      --to;
    }
    due[to] = moving;
  }
  for (uint32_t at = 0; at < due_count; ++at) {
    GranularVoice &voice = instrument.granular_voices[due[at]];
    if (!spawn_granular_grain(core, instrument, *asset, due[at])) break;
    // A voice that waited for a slot does not catch up the onsets it missed.
    voice.onset_phase = voice.onset_phase - voice.onset_threshold > onset_advance ? 0.0 : voice.onset_phase - voice.onset_threshold;
    voice.onset_threshold = std::fmax(kGranularMinimumPeriod, 1.0F + state.jitter * (next_granular_random(instrument) * 2.0F - 1.0F));
  }
  for (GranularVoice &voice : instrument.granular_voices) {
    if (voice.active) voice.scan_frames += scan_advance;
  }
  float left = 0.0F;
  float right = 0.0F;
  const uint32_t right_channel = asset->channel_count > 1 ? 1 : 0;
  const GrainSource source{
    .planes = {asset->planes[0], asset->planes[right_channel]},
    .channels = asset->channel_count > 1 ? 2U : 1U,
    .last = static_cast<int64_t>(asset->frame_count) - 1,
    .kernel = &core.sinc_kernels.granular,
  };
  for (uint32_t index = 0; index < state.max_grains; ++index) {
    GranularGrain &grain = instrument.grains[index];
    if (!grain.active) continue;
    if (grain.age >= grain.length) {
      grain = {};
      continue;
    }
    float sample[2];
    read_grain(source, grain, sample);
    const float gain = dsp::read_granular_window(core.granular_windows.tables[grain.window_row], static_cast<float>(grain.age) * grain.window_step) * voice_gain[grain.voice];
    left += sample[0] * gain * grain.gain_left;
    right += sample[1] * gain * grain.gain_right;
    const double last = static_cast<double>(source.last);
    for (size_t head = 0; head < (grain.split ? 2U : 1U); ++head) {
      grain.cursor[head] += grain.step[head];
      fold_head(grain.cursor[head], grain.step[head], last);
    }
    ++grain.age;
  }
  // Each voice's cloud is normalised as if it played alone, and the clouds add in power: the overlap is that of the voices
  // sounding at their own levels, so a chord is as loud as one note and a note ending or starting moves it smoothly. The pool caps
  // the grains of all of them together.
  const float voices = gain_peak > 0.0F && gain_power > 0.0F ? gain_power / (gain_peak * gain_peak) : 1.0F;
  const float overlap = std::fmin(state.density_hz * state.grain_size_ms * 0.001F * voices, static_cast<float>(state.max_grains));
  const float level = std::exp2(state.volume_db * kDecibelsToOctaves)
    / std::sqrt(2.0F * std::fmax(overlap * dsp::granular_window_power(core.granular_windows, state.shape), kGranularMinimumCloudPower));
  *left_output = std::isfinite(left) ? left * level : 0.0F;
  *right_output = std::isfinite(right) ? right * level : 0.0F;
}

// A note starts a voice (a note already held only comes back if it was releasing); a note-off lets its voice's envelope run out.
// At 32 held voices a new note takes the one steal_victim gives up, and the grains it started go with it.
bool apply_granular_instrument_event(
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  const daw_audio_instrument_event &event) {
  const std::uint32_t type = portable_instrument_event_type(event);
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER) {
    return instrument_declares_target(descriptor, event.note)
      && set_instrument_parameter(instrument, descriptor.kind, event.note, event.value);
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON) {
    GranularVoice *slot = nullptr;
    for (GranularVoice &voice : instrument.granular_voices) {
      if (voice.active && voice.note_id == event.note_id) {
        voice.released = false;
        return true;
      }
      if (!voice.active && slot == nullptr) slot = &voice;
    }
    if (slot == nullptr) slot = steal_victim(instrument.granular_voices, static_cast<uint32_t>(instrument.granular_voices.size()));
    end_granular_voice(instrument, static_cast<uint32_t>(slot - instrument.granular_voices.data()));
    *slot = {.note_id = event.note_id, .age = instrument.granular_next_note_age++, .velocity = event.value, .note = event.note, .active = true};
    return true;
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF) {
    for (GranularVoice &voice : instrument.granular_voices) {
      if (voice.active && voice.note_id == event.note_id) voice.released = true;
    }
    return true;
  }
  return type == DAW_AUDIO_INSTRUMENT_EVENT_SUSTAIN || type == DAW_AUDIO_INSTRUMENT_EVENT_EXPRESSION
    || (type >= DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND && type <= DAW_AUDIO_INSTRUMENT_EVENT_SLIDE);
}

bool apply_sample_instrument_event(
  Core &core,
  InstrumentNodeState &instrument,
  const daw_audio_instrument_state_descriptor &descriptor,
  const daw_audio_instrument_event &event) {
  const std::uint32_t type = portable_instrument_event_type(event);
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF) {
    for (SampleVoice &voice : instrument.sample_voices) {
      if (!voice.active || voice.note_id != event.note_id) continue;
      const daw_audio_sample_zone &zone = instrument.zones[voice.zone];
      const bool trigger = zone.playback_mode == DAW_AUDIO_SAMPLE_PLAYBACK_ONE_SHOT && zone.envelope_mode == DAW_AUDIO_SAMPLE_ENVELOPE_TRIGGER;
      if (!trigger) voice.released = true;
    }
    return true;
  }
  if (type == DAW_AUDIO_INSTRUMENT_EVENT_PARAMETER) {
    return instrument_declares_target(descriptor, event.note)
      && set_instrument_parameter(instrument, descriptor.kind, event.note, event.value);
  }
  if (type != DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON) return true;
  const daw_audio_sample_zone *selected = nullptr;
  uint32_t matching_group = 0;
  uint32_t *round_robin_cursor = nullptr;
  // Velocity is the MIDI integer (1 to 127) the value rounds to, so zones that share a boundary leave no gap.
  const uint32_t velocity = std::max(1U, static_cast<uint32_t>(std::lround(event.value * 127.0F)));
  const auto matches = [&](const daw_audio_sample_zone &zone) {
    return event.note >= zone.key_low && event.note <= zone.key_high && velocity >= zone.velocity_low && velocity <= zone.velocity_high;
  };
  for (uint32_t index = 0; index < instrument.sampler.zone_count; ++index) {
    const daw_audio_sample_zone &zone = instrument.zones[index];
    if (matches(zone)) {
      matching_group = zone.round_robin_group;
      if (matching_group == 0) {
        selected = &zone;
        break;
      }
      // A group keeps its place in the slot of its first zone, so no two groups share one.
      uint32_t first_of_group = 0;
      while (instrument.zones[first_of_group].round_robin_group != matching_group) ++first_of_group;
      round_robin_cursor = &instrument.round_robin_cursors[first_of_group];
      const uint32_t cursor = *round_robin_cursor;
      uint32_t group_count = 0;
      for (uint32_t group_index = 0; group_index < instrument.sampler.zone_count; ++group_index) {
        const daw_audio_sample_zone &candidate = instrument.zones[group_index];
        if (candidate.round_robin_group == matching_group && matches(candidate)) ++group_count;
      }
      const uint32_t selected_rank = cursor % group_count;
      for (uint32_t group_index = 0; group_index < instrument.sampler.zone_count; ++group_index) {
        const daw_audio_sample_zone &candidate = instrument.zones[group_index];
        if (candidate.round_robin_group != matching_group || !matches(candidate)) continue;
        uint32_t rank = 0;
        for (uint32_t other_index = 0; other_index < instrument.sampler.zone_count; ++other_index) {
          const daw_audio_sample_zone &other = instrument.zones[other_index];
          if (other.round_robin_group == matching_group && matches(other)
            && (other.round_robin_index < candidate.round_robin_index
              || (other.round_robin_index == candidate.round_robin_index && other_index < group_index))) {
            ++rank;
          }
        }
        if (rank == selected_rank) {
          selected = &candidate;
          break;
        }
      }
      if (selected == nullptr) selected = &zone;
      break;
    }
  }
  if (selected == nullptr) return true;
  AssetSlot *asset = find_asset(&core, selected->asset);
  if (asset == nullptr) return false;
  if (round_robin_cursor != nullptr) ++*round_robin_cursor;
  if (instrument.sampler.retrigger != 0) {
    for (SampleVoice &voice : instrument.sample_voices) {
      if (voice.active && voice.note == event.note) {
        voice.released = true;
        voice.forced_release_ms = kSampleTerminationFadeMilliseconds;
      }
    }
  }
  if (selected->choke_group != 0) {
    for (SampleVoice &voice : instrument.sample_voices) {
      if (voice.active && instrument.zones[voice.zone].choke_group == selected->choke_group) {
        voice.released = true;
        voice.forced_release_ms = kSampleTerminationFadeMilliseconds;
      }
    }
  }
  SampleVoice *voice = nullptr;
  for (uint32_t index = 0; index < descriptor.voice_capacity; ++index) {
    if (!instrument.sample_voices[index].active) {
      voice = &instrument.sample_voices[index];
      break;
    }
  }
  if (voice == nullptr) {
    voice = steal_victim(instrument.sample_voices, descriptor.voice_capacity);
    fade_out_voice(instrument.dying_sample_voices, *voice);
  }
  *voice = {.note_id = event.note_id, .note = event.note, .zone = static_cast<uint32_t>(selected - instrument.zones.data()),
    .velocity = event.value, .asset = selected->asset, .start_frame = selected->start_frame, .root_note = selected->root_note,
    .tune_cents = selected->tune_cents, .position = static_cast<double>(selected->reverse != 0 ? selected->end_frame - 1 : selected->start_frame),
    .increment = sample_voice_increment(core, *asset, event.note, *selected), .age = instrument.next_age++, .active = true,
    .hold_left = selected->hold_ms * static_cast<float>(core.config.sample_rate_hz) / 1000.0F, .reverse = selected->reverse != 0};
  return true;
}


}  // namespace daw::audio_core_internal
