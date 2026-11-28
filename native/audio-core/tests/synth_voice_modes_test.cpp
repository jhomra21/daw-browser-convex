// Synth voice modes (acceptance S6 (f)): steals against capacity with sub-voice groups, Mono legato, Glide, Unison detune,
// Drift determinism, Retrigger, voice survival across a publish, and the wire layout. Everything runs through the public C API of
// the core, one ctest per group (argv[1]).
#include "daw/audio_core.h"
#include "daw/audio_core_instrument_wire.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <span>
#include <vector>

namespace {

constexpr uint32_t kRate = 48000;
constexpr double kPi = 3.14159265358979323846;
int failures = 0;

void check(bool ok, const char *what, double actual = 0.0, double expected = 0.0) {
  if (ok) return;
  ++failures;
  std::fprintf(stderr, "FAIL: %s (actual %.6f, expected %.6f)\n", what, actual, expected);
}

void expect_ok(daw_audio_core_result result, const char *what) {
  check(result == DAW_AUDIO_CORE_OK, what, result, DAW_AUDIO_CORE_OK);
}

daw_audio_synth_state base_synth() {
  return {
    .version = 1, .seed = 7,
    .oscillators = {{.enabled = 1, .waveform = DAW_AUDIO_SYNTH_WAVEFORM_SINE, .level = 1.0F}},
    .filter_cutoff_hz = 1000.0F, .filter_sustain = 0.5F,
    .amp_attack_ms = 1.0F, .amp_decay_ms = 1.0F, .amp_sustain = 0.8F, .amp_release_ms = 50.0F,
    .lfo_rate_hz = 1.0F, .output_gain = 1.0F,
  };
}

struct Pending {
  uint32_t frame;
  uint32_t type;
  uint64_t note_id;
  uint32_t note;
  float value;
};

// One instrument node into a master; notes are queued at absolute frames and delivered in the block that holds them.
struct Rig {
  daw_audio_core_handle core = 0;
  daw_audio_synth_state synth;
  uint32_t capacity;
  uint32_t block;
  uint32_t revision = 0;
  uint32_t sequence = 0;
  uint32_t position = 0;
  std::vector<Pending> pending;
  std::vector<float> left, right;

  Rig(const daw_audio_synth_state &state, uint32_t voices, uint32_t block_frames = 128) : synth(state), capacity(voices), block(block_frames) {
    const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 4096, .max_channels = 2,
      .max_assets = 1, .sample_rate_hz = kRate};
    expect_ok(daw_audio_core_create(&config, &core), "create");
    commit();
  }
  ~Rig() { daw_audio_core_destroy(core); }
  Rig(const Rig &) = delete;
  Rig &operator=(const Rig &) = delete;

  void commit() {
    const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
      {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
        .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_SYNTH, .version = 1, .voice_capacity = capacity}},
      {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
    }};
    const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
    const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = revision + 1,
      .node_count = 2, .edge_count = 1, .nodes = nodes.data(), .edges = &edge};
    expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
    expect_ok(daw_audio_core_configure_synth(core, 1, &synth), "configure synth");
    expect_ok(daw_audio_core_publish(core, revision + 1), "publish");
    if (++revision == 1) {
      const daw_audio_transport_state transport{.epoch = 1, .running = 1};
      expect_ok(daw_audio_core_set_transport(core, &transport), "transport");
    }
  }
  void note_on(uint64_t id, uint32_t note, uint32_t frame, float velocity = 1.0F) {
    pending.push_back({frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_ON, id, note, velocity});
  }
  void note_off(uint64_t id, uint32_t note, uint32_t frame) { pending.push_back({frame, DAW_AUDIO_INSTRUMENT_EVENT_NOTE_OFF, id, note, 0.0F}); }
  void run(uint32_t frames) {
    const uint32_t end = position + frames;
    while (position < end) {
      const uint32_t count = std::min(block, end - position);
      std::vector<Pending> due;
      for (const Pending &event : pending) if (event.frame >= position && event.frame < position + count) due.push_back(event);
      std::stable_sort(due.begin(), due.end(), [](const Pending &a, const Pending &b) { return a.frame < b.frame; });
      std::vector<daw_audio_instrument_event> events;
      for (const Pending &event : due) {
        events.push_back({.node_id = 1, .note_id = event.note_id, .sequence = ++sequence, .epoch = 1, .frame_offset = event.frame - position,
          .type = event.type, .note = event.note, .value = event.value});
      }
      std::vector<float> out_left(count), out_right(count);
      float *outputs[]{out_left.data(), out_right.data()};
      const daw_audio_core_process_block request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = count, .channel_count = 2,
        .outputs = outputs, .graph_revision = revision, .transport_epoch = 1,
        .instrument_event_count = static_cast<uint32_t>(events.size()), .instrument_events = events.empty() ? nullptr : events.data()};
      expect_ok(daw_audio_core_process(core, &request), "process");
      left.insert(left.end(), out_left.begin(), out_left.end());
      right.insert(right.end(), out_right.begin(), out_right.end());
      position += count;
    }
  }
};

double rms(const std::vector<float> &signal, size_t from, size_t count) {
  double sum = 0.0;
  for (size_t index = from; index < from + count; ++index) sum += static_cast<double>(signal[index]) * signal[index];
  return std::sqrt(sum / static_cast<double>(count));
}

double largest_difference(const std::vector<float> &a, const std::vector<float> &b, size_t from) {
  double largest = 0.0;
  for (size_t index = from; index < std::min(a.size(), b.size()); ++index) largest = std::max(largest, static_cast<double>(std::fabs(a[index] - b[index])));
  return largest;
}

double peak(const std::vector<float> &signal, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t index = from; index < to; ++index) largest = std::max(largest, static_cast<double>(std::fabs(signal[index])));
  return largest;
}

// Times (in seconds) of the upward zero crossings, by linear interpolation.
std::vector<double> upward_crossings(const std::vector<float> &signal, size_t from, size_t to) {
  std::vector<double> times;
  for (size_t index = std::max<size_t>(from, 1); index < to; ++index) {
    if (signal[index - 1] < 0.0F && signal[index] >= 0.0F) {
      const double fraction = -static_cast<double>(signal[index - 1]) / (static_cast<double>(signal[index]) - signal[index - 1]);
      times.push_back((static_cast<double>(index - 1) + fraction) / kRate);
    }
  }
  return times;
}

double cents(double frequency, double reference) { return 1200.0 * std::log2(frequency / reference); }

// ---- steals against capacity -----------------------------------------------------------------------------------------------------

// A note that arrives with no free voice takes the whole group of the victim; after the 5 ms fade only the other notes sound,
// exactly as if the victim had never been played.
void steal_group(uint32_t mode, uint32_t capacity, const char *name) {
  daw_audio_synth_state synth = base_synth();
  synth.voice_mode = mode;
  synth.strength = 0.5F;
  synth.spread = 0.5F;
  Rig stolen(synth, capacity);
  Rig reference(synth, capacity);
  stolen.note_on(1, 60, 0);
  stolen.note_on(2, 64, 1000);
  stolen.note_on(3, 67, 2000);
  reference.note_on(2, 64, 1000);
  reference.note_on(3, 67, 2000);
  stolen.run(12000);
  reference.run(12000);
  const size_t settled = 2000 + 400;
  check(largest_difference(stolen.left, reference.left, settled) < 1e-5, name, largest_difference(stolen.left, reference.left, settled), 0.0);
  check(largest_difference(stolen.right, reference.right, settled) < 1e-5, name, largest_difference(stolen.right, reference.right, settled), 0.0);
  // The victim is not cut: in the first 5 ms the stolen run still carries it.
  check(largest_difference(stolen.left, reference.left, 2000) > 1e-3, "the stolen note fades instead of stopping", largest_difference(stolen.left, reference.left, 2000), 0.001);
}

// Capacity counts voices: 8 voices hold two Unison notes without a steal, 7 hold one.
void capacity_counts_voices() {
  daw_audio_synth_state synth = base_synth();
  synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
  Rig two(synth, 8);
  Rig first(synth, 4);
  Rig second(synth, 4);
  two.note_on(1, 60, 0);
  two.note_on(2, 64, 500);
  first.note_on(1, 60, 0);
  second.note_on(2, 64, 500);
  for (Rig *rig : {&two, &first, &second}) rig->run(6000);
  double error = 0.0;
  for (size_t index = 0; index < 6000; ++index) error = std::max(error, static_cast<double>(std::fabs(two.left[index] - first.left[index] - second.left[index])));
  check(error < 1e-5, "8 voices hold two Unison notes (4 voices each) without a steal", error, 0.0);

  Rig seven(synth, 7);
  Rig only_second(synth, 7);
  seven.note_on(1, 60, 0);
  seven.note_on(2, 64, 500);
  only_second.note_on(2, 64, 500);
  seven.run(6000);
  only_second.run(6000);
  check(largest_difference(seven.left, only_second.left, 1500) < 1e-5, "7 voices hold one Unison note: the second takes the first's group", largest_difference(seven.left, only_second.left, 1500), 0.0);
}

// ---- Mono ------------------------------------------------------------------------------------------------------------------------

daw_audio_synth_state mono_synth(uint32_t legato) {
  daw_audio_synth_state synth = base_synth();
  synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_MONO;
  synth.legato = legato;
  synth.thickness = 0.0F;
  synth.amp_attack_ms = 50.0F;
  synth.amp_sustain = 0.6F;
  return synth;
}

double lowest_level(const std::vector<float> &signal, size_t from, size_t to) {
  double lowest = 1e9;
  const size_t window = kRate / 100;
  for (size_t index = from; index + window <= to; index += 48) lowest = std::min(lowest, rms(signal, index, window));
  return lowest;
}

void mono_legato_keeps_the_envelope() {
  Rig legato(mono_synth(1), 4);
  Rig retriggered(mono_synth(0), 4);
  for (Rig *rig : {&legato, &retriggered}) {
    rig->note_on(1, 60, 0);
    rig->note_on(2, 64, 24000);
    rig->note_off(1, 60, 33600);
    rig->note_off(2, 64, 38400);
    rig->run(40000);
  }
  const double sustain = rms(legato.left, 19200, 2400);
  const double held = lowest_level(legato.left, 24000, 33600);
  check(held > 0.9 * sustain, "legato: the level between two overlapping notes stays above 0.9 x sustain", held / sustain, 0.9);
  const double dipped = lowest_level(retriggered.left, 24000, 26400);
  check(dipped < 0.5 * sustain, "without legato the new note attacks again (the test can tell the two apart)", dipped / sustain, 0.5);
  // The first note's release after the second one took over changes nothing: its voices belong to the second note now.
  check(rms(legato.left, 34000, 2400) > 0.9 * sustain, "releasing the first note does not release the second", rms(legato.left, 34000, 2400) / sustain, 0.9);
}

void mono_chokes_the_held_note() {
  Rig overlapped(mono_synth(0), 4);
  Rig alone(mono_synth(0), 4);
  overlapped.note_on(1, 60, 0);
  overlapped.note_on(2, 64, 24000);
  alone.note_on(2, 64, 24000);
  overlapped.run(36000);
  alone.run(36000);
  check(largest_difference(overlapped.left, alone.left, 24000 + 400) < 1e-5, "mono: a new note chokes the one still held",
    largest_difference(overlapped.left, alone.left, 24400), 0.0);
}

// ---- Glide -----------------------------------------------------------------------------------------------------------------------

struct Pitch {
  double time;
  double frequency;
};

std::vector<Pitch> pitch_track(const std::vector<float> &signal, size_t from, size_t to) {
  const std::vector<double> crossings = upward_crossings(signal, from, to);
  std::vector<Pitch> track;
  for (size_t index = 1; index < crossings.size(); ++index) {
    track.push_back({0.5 * (crossings[index] + crossings[index - 1]), 1.0 / (crossings[index] - crossings[index - 1])});
  }
  return track;
}

void glide(uint32_t from_note, uint32_t to_note, const char *name) {
  daw_audio_synth_state synth = mono_synth(1);
  synth.amp_attack_ms = 1.0F;
  synth.amp_sustain = 1.0F;
  synth.glide_ms = 100.0F;
  Rig rig(synth, 4);
  rig.note_on(1, from_note, 0);
  rig.note_on(2, to_note, 14400);
  rig.run(28800);
  const double start = 0.3;
  const double span = 0.1;
  const double from_hz = 440.0 * std::pow(2.0, (static_cast<double>(from_note) - 69.0) / 12.0);
  const double to_hz = 440.0 * std::pow(2.0, (static_cast<double>(to_note) - 69.0) / 12.0);
  const std::vector<Pitch> track = pitch_track(rig.left, 9600, 28800);
  const double low = std::min(from_hz, to_hz);
  const double high = std::max(from_hz, to_hz);
  double reached = -1.0;
  double outside = 0.0;
  double middle = 0.0;
  double middle_time = 0.0;
  for (const Pitch &pitch : track) {
    if (pitch.time < start - 0.002) check(std::fabs(cents(pitch.frequency, from_hz)) < 3.0, "before the overlapping note the pitch is the first note's", pitch.frequency, from_hz);
    if (pitch.frequency < low * 0.995 || pitch.frequency > high * 1.005) outside = std::max(outside, std::fabs(cents(pitch.frequency, std::clamp(pitch.frequency, low, high))));
    if (pitch.time > start && std::fabs(cents(pitch.frequency, to_hz)) < 8.0 && reached < 0.0) reached = pitch.time;
    if (std::fabs(pitch.time - (start + 0.5 * span)) < std::fabs(middle_time - (start + 0.5 * span))) {
      middle = pitch.frequency;
      middle_time = pitch.time;
    }
  }
  check(outside == 0.0, name, outside, 0.0);
  // The ramp is straight in the log domain: halfway through it the pitch is halfway in cents (the geometric mean of the notes).
  check(std::fabs(cents(middle, std::sqrt(from_hz * to_hz))) < 15.0, "the glide is linear in cents", middle, std::sqrt(from_hz * to_hz));
  check(reached > 0.0 && std::fabs(reached - (start + span)) <= 0.02 * span, "the target pitch is reached within 2% of the glide time", reached - (start + span), 0.02 * span);
  for (const Pitch &pitch : track) {
    if (pitch.time > start + span + 0.002) check(std::fabs(cents(pitch.frequency, to_hz)) < 3.0, "after the glide the pitch is the target", pitch.frequency, to_hz);
  }
}

// ---- Unison ----------------------------------------------------------------------------------------------------------------------

std::vector<std::complex<double>> fft(std::vector<std::complex<double>> data) {
  const size_t size = data.size();
  for (size_t index = 1, other = 0; index < size; ++index) {
    size_t bit = size >> 1;
    for (; other & bit; bit >>= 1) other ^= bit;
    other ^= bit;
    if (index < other) std::swap(data[index], data[other]);
  }
  for (size_t length = 2; length <= size; length <<= 1) {
    const std::complex<double> step = std::polar(1.0, -2.0 * kPi / static_cast<double>(length));
    for (size_t start = 0; start < size; start += length) {
      std::complex<double> twiddle = 1.0;
      for (size_t index = 0; index < length / 2; ++index, twiddle *= step) {
        const std::complex<double> even = data[start + index];
        const std::complex<double> odd = data[start + index + length / 2] * twiddle;
        data[start + index] = even + odd;
        data[start + index + length / 2] = even - odd;
      }
    }
  }
  return data;
}

// The frequencies of the spectral peaks within 30 dB of the largest, refined by a parabola through the log power of the neighbours.
std::vector<double> spectral_peaks(const std::vector<float> &signal, size_t from, size_t size) {
  std::vector<std::complex<double>> data(size);
  for (size_t n = 0; n < size; ++n) {
    const double phase = 2.0 * kPi * static_cast<double>(n) / static_cast<double>(size);
    const double window = 0.35875 - 0.48829 * std::cos(phase) + 0.14128 * std::cos(2.0 * phase) - 0.01168 * std::cos(3.0 * phase);
    data[n] = window * signal[from + n];
  }
  data = fft(data);
  std::vector<double> power(size / 2);
  double largest = 0.0;
  for (size_t bin = 0; bin < size / 2; ++bin) {
    power[bin] = std::norm(data[bin]);
    largest = std::max(largest, power[bin]);
  }
  std::vector<double> peaks;
  for (size_t bin = 2; bin + 2 < size / 2; ++bin) {
    if (power[bin] < largest * 1e-3 || power[bin] < power[bin - 1] || power[bin] <= power[bin + 1]) continue;
    const double a = std::log(power[bin - 1]);
    const double b = std::log(power[bin]);
    const double c = std::log(power[bin + 1]);
    peaks.push_back((static_cast<double>(bin) + 0.5 * (a - c) / (a - 2.0 * b + c)) * kRate / static_cast<double>(size));
  }
  return peaks;
}

void unison_split(float strength) {
  daw_audio_synth_state synth = base_synth();
  synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
  synth.strength = strength;
  Rig rig(synth, 4);
  rig.note_on(1, 84, 0);
  rig.run(12000 + 131072);
  const double centre = 440.0 * std::pow(2.0, 15.0 / 12.0);
  const std::vector<double> peaks = spectral_peaks(rig.left, 12000, 131072);
  check(peaks.size() == 4, "unison 4 shows four spectral peaks", static_cast<double>(peaks.size()), 4.0);
  if (peaks.size() != 4) return;
  const double outer = 50.0 * strength;
  const std::array<double, 4> expected{-outer, -outer / 3.0, outer / 3.0, outer};
  for (size_t index = 0; index < 4; ++index) {
    check(std::fabs(cents(peaks[index], centre) - expected[index]) <= 1.0, "a unison voice sits at its detune", cents(peaks[index], centre), expected[index]);
  }
  check(std::fabs(cents(peaks[3], peaks[0]) - 2.0 * outer) <= 1.0, "the outer peaks split by twice the set offset", cents(peaks[3], peaks[0]), 2.0 * outer);
}

// ---- Drift -----------------------------------------------------------------------------------------------------------------------

daw_audio_synth_state drift_synth(float drift) {
  daw_audio_synth_state synth = base_synth();
  synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_STEREO;
  synth.spread = 1.0F;
  synth.drift = drift;
  return synth;
}

void drift_is_deterministic_and_zero_is_exact() {
  for (const float drift : {0.0F, 0.6F}) {
    daw_audio_synth_state synth = base_synth();
    synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
    synth.drift = drift;
    synth.noise_enabled = 1;
    synth.noise_level = 0.1F;
    synth.filter_enabled = 1;
    synth.filter_cutoff_hz = 2000.0F;
    synth.free_running = 1;
    Rig first(synth, 8, 128);
    Rig second(synth, 8, 128);
    Rig export_like(synth, 8, 4096);
    Rig live_like(synth, 8, 64);
    for (Rig *rig : {&first, &second, &export_like, &live_like}) {
      rig->note_on(1, 60, 0);
      rig->note_on(2, 67, 4100);
      rig->note_off(1, 60, 20000);
      rig->run(48000);
    }
    check(first.left == second.left && first.right == second.right, "two renders are bit-identical", drift, 0.0);
    check(export_like.left == live_like.left && export_like.right == live_like.right, "a render in 4096-frame blocks matches one in 64-frame blocks", drift, 0.0);
    check(first.left == live_like.left, "a 128-frame render matches the 64-frame one", drift, 0.0);
  }
  Rig quiet(drift_synth(0.0F), 2);
  Rig drifting(drift_synth(0.8F), 2);
  for (Rig *rig : {&quiet, &drifting}) {
    rig->note_on(1, 69, 0);
    rig->run(4 * kRate);
  }
  check(largest_difference(quiet.left, drifting.left, 1000) > 1e-2, "drift changes the sound", largest_difference(quiet.left, drifting.left, 1000), 0.01);
}

// Stereo with Spread 1 puts one voice of the note in each channel, so the two pitches can be read apart.
void drift_spreads_the_voices_of_a_note() {
  const float amount = 0.8F;
  const double limit = static_cast<double>(DAW_AUDIO_SYNTH_DRIFT_MAX_CENTS) * amount;
  Rig steady(drift_synth(0.0F), 2);
  steady.note_on(1, 69, 0);
  steady.run(2 * kRate);
  for (const Pitch &pitch : pitch_track(steady.left, 4800, 2 * kRate)) check(std::fabs(cents(pitch.frequency, 440.0)) < 0.5, "drift 0: the voice is at its pitch", pitch.frequency, 440.0);

  Rig rig(drift_synth(amount), 2);
  rig.note_on(1, 69, 0);
  rig.run(5 * kRate);
  double widest_gap = 0.0;
  double widest_deviation = 0.0;
  const uint32_t window = kRate / 4;
  for (size_t from = 4800; from + window <= 5 * kRate; from += window) {
    const auto average = [&](const std::vector<float> &signal) {
      const std::vector<double> times = upward_crossings(signal, from, from + window);
      return static_cast<double>(times.size() - 1) / (times.back() - times.front());
    };
    const double left = cents(average(rig.left), 440.0);
    const double right = cents(average(rig.right), 440.0);
    widest_gap = std::max(widest_gap, std::fabs(left - right));
    widest_deviation = std::max({widest_deviation, std::fabs(left), std::fabs(right)});
  }
  check(widest_gap > 1.0, "drift > 0: the two voices of a note differ in pitch", widest_gap, 1.0);
  check(widest_gap <= 2.0 * limit + 0.2, "the voices differ by no more than twice the set maximum", widest_gap, 2.0 * limit);
  check(widest_deviation <= limit + 0.2, "a voice strays no further than the set maximum", widest_deviation, limit);
}

// ---- Retrigger -------------------------------------------------------------------------------------------------------------------

void retrigger_sets_the_starting_phase() {
  const auto render = [](uint32_t free_running, uint64_t id) {
    daw_audio_synth_state synth = base_synth();
    synth.free_running = free_running;
    Rig rig(synth, 4);
    rig.note_on(id, 60, 0);
    rig.run(2000);
    return rig.left;
  };
  check(render(0, 1) == render(0, 2), "Retrigger on: every note starts at the same phase", 0.0, 0.0);
  check(render(1, 1) == render(1, 1), "Retrigger off: a note id gives the same start every time", 0.0, 0.0);
  check(largest_difference(render(1, 1), render(1, 2), 0) > 1e-2, "Retrigger off: notes start at different phases", largest_difference(render(1, 1), render(1, 2), 0), 0.01);
}

// ---- Publication ----------------------------------------------------------------------------------------------------------------

// A publish that lowers the capacity keeps whole groups: the newest note's four voices stay together (capacity 4), and a capacity
// that fits one group and a half (6) does not keep half of another.
void publication_keeps_whole_groups(uint32_t lowered) {
  daw_audio_synth_state synth = base_synth();
  synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
  Rig edited(synth, 8);
  Rig reference(synth, 4);
  edited.note_on(1, 60, 0);
  edited.note_on(2, 64, 384);
  reference.note_on(2, 64, 384);
  edited.run(12800);
  reference.run(12800);
  edited.capacity = lowered;
  edited.commit();
  edited.run(9600);
  reference.run(9600);
  check(largest_difference(edited.left, reference.left, 12800 + 1200) < 1e-4, "a lowered capacity leaves the newest note's whole group sounding and nothing else",
    largest_difference(edited.left, reference.left, 14000), 0.0);
  check(peak(edited.left, 20000, 22400) > 0.1, "the newest note goes on sounding", peak(edited.left, 20000, 22400), 0.1);
}

// ---- Wire ------------------------------------------------------------------------------------------------------------------------

void wire_size_and_layout() {
  static_assert(sizeof(daw_audio_synth_state) == 208 && daw::audio_core_wire::kSynthStateBytes == 208);
  daw_audio_synth_state state = base_synth();
  state.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
  state.legato = 1;
  state.free_running = 1;
  state.glide_ms = 123.0F;
  state.thickness = 0.25F;
  state.spread = 0.5F;
  state.strength = 0.75F;
  state.drift = 0.125F;
  std::array<std::uint8_t, 208> bytes{};
  std::memcpy(bytes.data(), &state, bytes.size());
  daw_audio_synth_state decoded{};
  check(daw::audio_core_wire::DecodeSynthState(bytes, &decoded), "the 208-byte state decodes");
  check(std::memcmp(&decoded, &state, sizeof(state)) == 0, "decoding gives back every field");
  check(!daw::audio_core_wire::DecodeSynthState(std::span<const std::uint8_t>(bytes.data(), 176), &decoded), "the old 176-byte state is refused");
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  const auto is = [group](const char *name) { return std::strcmp(group, name) == 0; };
  if (is("steal")) {
    steal_group(DAW_AUDIO_SYNTH_VOICE_MODE_POLY, 2, "poly: the oldest note is gone after its fade");
    steal_group(DAW_AUDIO_SYNTH_VOICE_MODE_STEREO, 4, "stereo: both voices of the oldest note are gone after the fade");
    steal_group(DAW_AUDIO_SYNTH_VOICE_MODE_UNISON, 8, "unison: all four voices of the oldest note are gone after the fade");
    capacity_counts_voices();
  } else if (is("mono")) {
    mono_legato_keeps_the_envelope();
    mono_chokes_the_held_note();
  } else if (is("glide")) {
    glide(57, 69, "glide up does not overshoot");
    glide(69, 57, "glide down does not undershoot");
  } else if (is("unison")) {
    unison_split(0.6F);
    unison_split(1.0F);
  } else if (is("drift")) {
    drift_is_deterministic_and_zero_is_exact();
    drift_spreads_the_voices_of_a_note();
  } else if (is("retrigger")) {
    retrigger_sets_the_starting_phase();
  } else if (is("publication")) {
    publication_keeps_whole_groups(4);
    publication_keeps_whole_groups(6);
  } else if (is("wire")) {
    wire_size_and_layout();
  } else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
