// Synth modulation and velocity (acceptance S7 (f), S9 (f)): amp LFO range, LFO rate and tempo sync, deterministic Sample & Hold and
// Wander, the mod matrix (sources, destinations, per-voice routing, clamping), Vel > Vol, LFO phase across notes and publishes, and the
// wire layout. Everything runs through the public C API of the core, one ctest per group (argv[1]).
#include "synth_test_rig.h"

#include <cstddef>
#include <cstring>

namespace {

// A sine at full level through nothing else, with a flat envelope: the level of the output is the gain the voice applies.
daw_audio_synth_state tone_synth() {
  daw_audio_synth_state synth = base_synth();
  synth.amp_sustain = 1.0F;
  return synth;
}

// Noise through a low-pass: the output's colour follows the cutoff, so two renders that agree have the same cutoff.
daw_audio_synth_state noise_synth(float cutoff_hz) {
  daw_audio_synth_state synth = base_synth();
  synth.oscillators[0].enabled = 0;
  synth.noise_enabled = 1;
  synth.noise_level = 0.5F;
  synth.filter_enabled = 1;
  synth.filter_cutoff_hz = cutoff_hz;
  synth.filter_sustain = 1.0F;
  synth.amp_sustain = 1.0F;
  synth.velocity_floor = 1.0F;
  return synth;
}

void slot(daw_audio_synth_state &synth, uint32_t index, uint32_t source, uint32_t destination, float amount) {
  synth.mod_source[index] = source;
  synth.mod_destination[index] = destination;
  synth.mod_amount[index] = amount;
}

std::vector<float> render(const daw_audio_synth_state &synth, uint32_t note, float velocity, uint32_t frames, uint32_t block = 128) {
  Rig rig(synth, 4, block);
  rig.note_on(1, note, 0, velocity);
  rig.run(frames);
  return rig.left;
}

double db(double ratio) { return 20.0 * std::log10(ratio); }

double level_at(const daw_audio_synth_state &synth, float velocity) { return rms(render(synth, 60, velocity, 9600), 2400, 4800); }

// ---- S7: amp LFO is a tremolo that never passes the unmodulated peak -------------------------------------------------------------

void amp_lfo_never_exceeds_the_unmodulated_peak() {
  const std::vector<float> plain = render(tone_synth(), 60, 1.0F, 96000);
  const double plain_peak = peak(plain, 4800, plain.size());
  for (uint32_t waveform = DAW_AUDIO_SYNTH_LFO_SINE; waveform <= DAW_AUDIO_SYNTH_LFO_WANDER; ++waveform) {
    daw_audio_synth_state synth = tone_synth();
    synth.lfo_enabled = 1;
    synth.lfo_waveform = waveform;
    synth.lfo_rate_hz = 3.0F;
    synth.lfo_amplitude = 1.0F;
    const std::vector<float> modulated = render(synth, 60, 1.0F, 96000);
    char name[96];
    std::snprintf(name, sizeof(name), "amp LFO %u amount 1: peak <= the unmodulated peak", waveform);
    check(peak(modulated, 4800, modulated.size()) <= plain_peak * 1.000001, name, peak(modulated, 4800, modulated.size()), plain_peak);
  }
  daw_audio_synth_state square = tone_synth();
  square.lfo_enabled = 1;
  square.lfo_waveform = DAW_AUDIO_SYNTH_LFO_SQUARE;
  square.lfo_rate_hz = 2.0F;
  square.lfo_amplitude = 1.0F;
  const std::vector<float> gated = render(square, 60, 1.0F, 96000);
  check(rms(gated, 7200, 2400) < 0.02 * rms(plain, 7200, 2400), "amp LFO square at amount 1 turns the level down to nothing", rms(gated, 7200, 2400), 0.0);
  check(rms(gated, 31200, 2400) > 0.98 * rms(plain, 31200, 2400), "and back up to the unmodulated level, not past it", rms(gated, 31200, 2400), rms(plain, 31200, 2400));
}

// ---- S7: rate -------------------------------------------------------------------------------------------------------------------

// Starts (in seconds) of the stretches where a 2 kHz-ish tone is loud, from the rms of 24-sample windows.
std::vector<double> rising_edges(const std::vector<float> &signal) {
  std::vector<double> edges;
  bool loud = false;
  for (size_t index = 0; index + 24 <= signal.size(); index += 24) {
    const bool now = rms(signal, index, 24) > 0.35;
    if (now && !loud && index > 0) edges.push_back(static_cast<double>(index) / kRate);
    loud = now;
  }
  return edges;
}

daw_audio_synth_state gated_tone(float rate_hz) {
  daw_audio_synth_state synth = tone_synth();
  synth.lfo_enabled = 1;
  synth.lfo_waveform = DAW_AUDIO_SYNTH_LFO_SQUARE;
  synth.lfo_rate_hz = rate_hz;
  synth.lfo_amplitude = 1.0F;
  return synth;
}

void rate_is_accurate_over_ten_seconds() {
  for (const float rate : {0.5F, 5.0F, 7.3F, 100.0F}) {
    const std::vector<float> signal = render(gated_tone(rate), 96, 1.0F, 480000, 1024);
    const std::vector<double> edges = rising_edges(signal);
    char name[96];
    std::snprintf(name, sizeof(name), "LFO at %.1f Hz: enough cycles in 10 s", rate);
    check(edges.size() >= 4, name, static_cast<double>(edges.size()), 4.0);
    if (edges.size() < 4) continue;
    const double measured = static_cast<double>(edges.size() - 1) / (edges.back() - edges.front());
    std::snprintf(name, sizeof(name), "LFO at %.1f Hz: rate within 0.1%% over 10 s", rate);
    check(std::fabs(measured / rate - 1.0) < 0.001, name, measured, rate);
  }
}

// A quarter note is one beat: 2 Hz at 120 bpm, 1 Hz after a tempo change to 60, whatever the Rate knob says.
void sync_follows_the_tempo() {
  daw_audio_synth_state synth = gated_tone(50.0F);
  synth.lfo_sync = 1;
  synth.lfo_division = 5;
  Rig rig(synth, 4, 256);
  rig.set_tempo(120.0);
  rig.note_on(1, 96, 0);
  rig.run(240000);
  rig.set_tempo(60.0);
  rig.run(240000);
  const std::vector<double> edges = rising_edges(rig.left);
  std::vector<double> first;
  std::vector<double> second;
  for (const double edge : edges) (edge < 4.9 ? first : edge > 5.6 ? second : first).push_back(edge);
  check(first.size() >= 8 && second.size() >= 3, "sync: cycles before and after the tempo change", static_cast<double>(second.size()), 3.0);
  if (first.size() < 8 || second.size() < 3) return;
  const double before = (first.back() - first.front()) / static_cast<double>(first.size() - 1);
  const double after = (second.back() - second.front()) / static_cast<double>(second.size() - 1);
  check(std::fabs(before - 0.5) < 0.0005, "sync: a quarter note at 120 bpm cycles every 0.5 s", before, 0.5);
  check(std::fabs(after - 1.0) < 0.001, "sync: the next cycles follow the new tempo (1 s at 60 bpm)", after, 1.0);
}

// ---- S7: Sample & Hold and Wander render the same everywhere ----------------------------------------------------------------------

void random_waveforms_are_deterministic() {
  for (const uint32_t waveform : {DAW_AUDIO_SYNTH_LFO_SAMPLE_HOLD, DAW_AUDIO_SYNTH_LFO_WANDER}) {
    daw_audio_synth_state synth = tone_synth();
    synth.lfo_enabled = 1;
    synth.lfo_waveform = waveform;
    synth.lfo_rate_hz = 8.0F;
    synth.lfo_amplitude = 1.0F;
    synth.lfo_pitch_cents = 100.0F;
    const std::vector<float> first = render(synth, 60, 1.0F, 96000);
    const std::vector<float> again = render(synth, 60, 1.0F, 96000);
    const std::vector<float> blocks = render(synth, 60, 1.0F, 96000, 1000);
    const std::vector<float> shorter = render(synth, 60, 1.0F, 48000);
    check(first == again, "the same render twice is bit-identical", largest_difference(first, again, 0), 0.0);
    check(first == blocks, "live-sized and export-sized blocks give the same samples", largest_difference(first, blocks, 0), 0.0);
    check(std::equal(shorter.begin(), shorter.end(), first.begin()), "a longer render starts with the shorter one", largest_difference(first, shorter, 0), 0.0);
    std::vector<int> levels;
    for (size_t index = 0; index + 2400 <= first.size(); index += 2400) levels.push_back(static_cast<int>(rms(first, index, 2400) * 50.0));
    std::sort(levels.begin(), levels.end());
    check(std::unique(levels.begin(), levels.end()) - levels.begin() >= 4, "the random LFO takes several different levels", 0.0, 4.0);
  }
}

// ---- S7: matrix -----------------------------------------------------------------------------------------------------------------

// The matrix moves the cutoff by DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES x source x amount: a render with the slot equals a render with the
// cutoff set that many octaves away and no slot.
void velocity_moves_the_cutoff() {
  for (const float velocity : {0.2F, 1.0F}) {
    daw_audio_synth_state routed = noise_synth(500.0F);
    slot(routed, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY, 1.0F);
    const daw_audio_synth_state set = noise_synth(500.0F * std::exp2(DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES * velocity));
    const std::vector<float> a = render(routed, 60, velocity, 9600);
    const std::vector<float> b = render(set, 60, velocity, 9600);
    char name[96];
    std::snprintf(name, sizeof(name), "Velocity -> LP Frequency at 100%%, velocity %.1f: the cutoff sits %.1f octaves up", velocity, DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES * velocity);
    check(largest_difference(a, b, 0) < 1e-4, name, largest_difference(a, b, 0), 0.0);
  }
  daw_audio_synth_state routed = noise_synth(500.0F);
  slot(routed, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY, 1.0F);
  check(rms(render(routed, 60, 1.0F, 9600), 2400, 4800) > 1.5 * rms(render(routed, 60, 0.2F, 9600), 2400, 4800),
    "the louder, brighter noise of velocity 1 (4 octaves above velocity 0.2)", 0.0, 1.5);
}

void every_source_moves_a_destination() {
  struct Case {
    uint32_t source;
    uint32_t note;
    float octaves;
    const char *name;
  };
  const Case cases[] = {
    {DAW_AUDIO_SYNTH_MOD_SOURCE_KEY, 72, DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES * 0.2F, "Key: (note - 60) / 60"},
    {DAW_AUDIO_SYNTH_MOD_SOURCE_ENV2, 60, DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES, "Env 2: the filter envelope at its sustain of 1"},
  };
  for (const Case &item : cases) {
    daw_audio_synth_state routed = noise_synth(500.0F);
    routed.filter_attack_ms = 1.0F;
    slot(routed, 0, item.source, DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY, 1.0F);
    daw_audio_synth_state set = noise_synth(500.0F * std::exp2(item.octaves));
    set.filter_attack_ms = 1.0F;
    check(largest_difference(render(routed, item.note, 1.0F, 9600), render(set, item.note, 1.0F, 9600), 2400) < 1e-4, item.name, 0.0, 0.0);
  }
  daw_audio_synth_state routed = noise_synth(500.0F);
  routed.lfo_enabled = 1;
  routed.lfo_waveform = DAW_AUDIO_SYNTH_LFO_TRIANGLE;
  routed.lfo_rate_hz = 4.0F;
  slot(routed, 2, DAW_AUDIO_SYNTH_MOD_SOURCE_LFO, DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY, 1.0F);
  daw_audio_synth_state set = noise_synth(500.0F);
  set.lfo_enabled = 1;
  set.lfo_waveform = DAW_AUDIO_SYNTH_LFO_TRIANGLE;
  set.lfo_rate_hz = 4.0F;
  set.lfo_filter_octaves = DAW_AUDIO_SYNTH_MOD_FILTER_OCTAVES;
  check(largest_difference(render(routed, 60, 1.0F, 24000), render(set, 60, 1.0F, 24000), 0) < 1e-4,
    "LFO in the third slot equals the LFO's own filter depth of the same octaves", 0.0, 0.0);
}

// Two notes of different velocity and key sound at once; each takes its own source values, so the mix is the sum of the two alone.
void matrix_applies_per_voice() {
  daw_audio_synth_state synth = noise_synth(800.0F);
  synth.oscillators[1] = {.enabled = 1, .waveform = DAW_AUDIO_SYNTH_WAVEFORM_SAWTOOTH, .level = 0.5F};
  slot(synth, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY, 0.6F);
  slot(synth, 1, DAW_AUDIO_SYNTH_MOD_SOURCE_KEY, DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC2_DETUNE, 1.0F);
  slot(synth, 2, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME, 1.0F);
  Rig both(synth, 4);
  Rig low(synth, 4);
  Rig high(synth, 4);
  both.note_on(1, 48, 0, 0.3F);
  both.note_on(2, 79, 0, 1.0F);
  low.note_on(1, 48, 0, 0.3F);
  high.note_on(2, 79, 0, 1.0F);
  for (Rig *rig : {&both, &low, &high}) rig->run(9600);
  double error = 0.0;
  for (size_t index = 0; index < 9600; ++index) error = std::max(error, static_cast<double>(std::fabs(both.left[index] - low.left[index] - high.left[index])));
  check(error < 1e-5, "two voices with different velocity and key: the mix is the sum of each alone", error, 0.0);
  check(peak(low.left, 2400, 9600) > 1e-3 && peak(high.left, 2400, 9600) > 1e-3, "both voices sound", 0.0, 0.0);
}

void matrix_stays_in_range() {
  daw_audio_synth_state level = tone_synth();
  level.oscillators[0].level = 0.5F;
  level.velocity_floor = 1.0F;
  daw_audio_synth_state boosted = level;
  for (uint32_t index = 0; index < 3; ++index) slot(boosted, index, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_GAIN, 1.0F);
  daw_audio_synth_state full = level;
  full.oscillators[0].level = 1.0F;
  check(largest_difference(render(boosted, 60, 1.0F, 4800), render(full, 60, 1.0F, 4800), 0) < 1e-5,
    "three slots on Osc 1 Gain sum, then stop at the knob's top (level 1)", 0.0, 0.0);
  daw_audio_synth_state cut = level;
  for (uint32_t index = 0; index < 3; ++index) slot(cut, index, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_GAIN, -1.0F);
  check(peak(render(cut, 60, 1.0F, 4800), 0, 4800) < 1e-6, "three negative slots stop at the knob's bottom (silence)", peak(render(cut, 60, 1.0F, 4800), 0, 4800), 0.0);
  // Main Volume adds 1.5 x source x amount to the output gain, in the knob's own range of 0 to 1.5.
  daw_audio_synth_state volume = level;
  volume.oscillators[0].level = 1.0F;
  volume.output_gain = 0.5F;
  slot(volume, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME, 0.5F);
  check(std::fabs(db(level_at(volume, 1.0F) / level_at(volume, 0.2F)) - db(1.25 / 0.65)) < 0.1, "Velocity -> Main Volume: gain 0.5 + 1.5 x 0.5 x velocity", 0.0, db(1.25 / 0.65));
  volume.output_gain = 1.5F;
  slot(volume, 1, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME, 1.0F);
  daw_audio_synth_state top = volume;
  top.mod_amount[0] = top.mod_amount[1] = 0.0F;
  check(level_at(volume, 1.0F) <= level_at(top, 1.0F) * 1.000001, "the gain stops at the knob's top of 1.5", 0.0, 0.0);
}

// ---- S9: Vel > Vol --------------------------------------------------------------------------------------------------------------

void velocity_response() {
  for (const float amount : {0.0F, 0.5F, 1.0F}) {
    daw_audio_synth_state synth = tone_synth();
    synth.velocity_floor = 1.0F - amount;
    const double expected = db((1.0 - amount) + amount * 0.25);
    const double measured = db(level_at(synth, 0.25F) / level_at(synth, 1.0F));
    char name[96];
    std::snprintf(name, sizeof(name), "Vel > Vol %.0f%%: velocity 0.25 against 1.0 within 0.1 dB", amount * 100.0F);
    check(std::fabs(measured - expected) < 0.1, name, measured, expected);
  }
  const daw_audio_synth_state today = tone_synth();
  check(std::fabs(db(level_at(today, 0.25F) / level_at(today, 1.0F)) - db(0.25)) < 0.1, "the default word (0) keeps the linear response", 0.0, db(0.25));
  // The slot takes the gain to 1 - 1.5 x 0.4 x velocity: 0.7 at velocity 0.5, 0.4 at 1.
  for (const float floor : {0.0F, 1.0F}) {
    daw_audio_synth_state both = tone_synth();
    both.velocity_floor = floor;
    slot(both, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME, -0.4F);
    const double expected = db((floor == 0.0F ? 0.5 : 1.0) * 0.7 / 0.4);
    check(std::fabs(db(level_at(both, 0.5F) / level_at(both, 1.0F)) - expected) < 0.1,
      floor == 0.0F ? "Vel > Vol 100% and a Velocity -> Main Volume slot apply once each" : "Vel > Vol 0% leaves the slot's own effect alone", 0.0, expected);
  }
}

// ---- S7: LFO phase --------------------------------------------------------------------------------------------------------------

daw_audio_synth_state slow_tremolo(uint32_t free_running) {
  daw_audio_synth_state synth = tone_synth();
  synth.lfo_enabled = 1;
  synth.lfo_waveform = DAW_AUDIO_SYNTH_LFO_SAW_UP;
  synth.lfo_rate_hz = 3.0F;
  synth.lfo_amplitude = 1.0F;
  synth.lfo_free_running = free_running;
  return synth;
}

// Retrigger: every note starts the LFO at the same place; free-running: one LFO for the instrument, so a later note joins it where it is.
void retrigger_restarts_the_lfo() {
  for (const uint32_t free_running : {0U, 1U}) {
    Rig rig(slow_tremolo(free_running), 4);
    rig.note_on(1, 60, 0);
    rig.note_off(1, 60, 12000);
    rig.note_on(2, 60, 24000);
    rig.run(36000);
    const double difference = largest_difference(std::vector<float>(rig.left.begin(), rig.left.begin() + 9600), std::vector<float>(rig.left.begin() + 24000, rig.left.begin() + 33600), 0);
    if (free_running == 0) check(difference < 1e-5, "Retrigger: a later note repeats the first note's LFO", difference, 0.0);
    else check(difference > 1e-2, "free-running: a later note joins the LFO where it is", difference, 0.01);
  }
}

// A publish in the middle of a note (here: a raised capacity, which seeds a new instrument) goes on from the phase the LFO was at.
void publication_keeps_the_lfo_phase() {
  for (const uint32_t free_running : {0U, 1U}) {
    Rig edited(slow_tremolo(free_running), 4);
    Rig reference(slow_tremolo(free_running), 4);
    edited.note_on(1, 60, 0);
    reference.note_on(1, 60, 0);
    edited.run(7200);
    reference.run(7200);
    edited.capacity = 8;
    edited.commit();
    edited.run(12000);
    reference.run(12000);
    const double difference = largest_difference(edited.left, reference.left, 7200 + 1200);
    check(difference < 1e-4, free_running == 0 ? "a publish mid-note does not restart a retriggered LFO" : "a publish mid-note does not restart the free-running LFO", difference, 0.0);
  }
}

// ---- Wire -----------------------------------------------------------------------------------------------------------------------

void wire_layout() {
  static_assert(sizeof(daw_audio_synth_state) == 260 && daw::audio_core_wire::kSynthStateBytes == 260);
  static_assert(offsetof(daw_audio_synth_state, lfo_sync) == 208 && offsetof(daw_audio_synth_state, lfo_division) == 212
    && offsetof(daw_audio_synth_state, lfo_free_running) == 216 && offsetof(daw_audio_synth_state, velocity_floor) == 220
    && offsetof(daw_audio_synth_state, mod_source) == 224 && offsetof(daw_audio_synth_state, mod_destination) == 236
    && offsetof(daw_audio_synth_state, mod_amount) == 248);
  daw_audio_synth_state state = base_synth();
  state.lfo_waveform = DAW_AUDIO_SYNTH_LFO_WANDER;
  state.lfo_sync = 1;
  state.lfo_division = 9;
  state.lfo_free_running = 1;
  state.velocity_floor = 0.25F;
  slot(state, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_KEY, DAW_AUDIO_SYNTH_MOD_DESTINATION_LFO_RATE, -0.5F);
  slot(state, 2, DAW_AUDIO_SYNTH_MOD_SOURCE_VELOCITY, DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME, 1.0F);
  std::array<std::uint8_t, 260> bytes{};
  std::memcpy(bytes.data(), &state, bytes.size());
  daw_audio_synth_state decoded{};
  check(daw::audio_core_wire::DecodeSynthState(bytes, &decoded), "the 260-byte state decodes");
  check(std::memcmp(&decoded, &state, sizeof(state)) == 0, "decoding gives back every field");
  check(!daw::audio_core_wire::DecodeSynthState(std::span<const std::uint8_t>(bytes.data(), 208), &decoded), "the 208-byte state is refused");
  daw_audio_core_handle core = 0;
  const daw_audio_core_config config{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .max_frames_per_block = 128, .max_channels = 2, .max_assets = 1, .sample_rate_hz = kRate};
  expect_ok(daw_audio_core_create(&config, &core), "create");
  const std::array<daw_audio_graph_node_descriptor, 2> nodes{{
    {.id = 1, .kind = DAW_AUDIO_GRAPH_NODE_INSTRUMENT, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO,
      .instrument = {.kind = DAW_AUDIO_INSTRUMENT_KIND_SYNTH, .version = 1, .voice_capacity = 4}},
    {.id = 2, .kind = DAW_AUDIO_GRAPH_NODE_MASTER, .input_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO, .output_layout = DAW_AUDIO_GRAPH_LAYOUT_STEREO},
  }};
  const daw_audio_graph_edge_descriptor edge{.id = 1, .from_node_id = 1, .to_node_id = 2, .gain = 1.0F, .tap = DAW_AUDIO_GRAPH_EDGE_POST_FADER};
  const daw_audio_graph_prepare_request request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .graph_revision = 1, .node_count = 2, .edge_count = 1, .nodes = nodes.data(), .edges = &edge};
  expect_ok(daw_audio_core_prepare_graph(core, &request), "prepare");
  expect_ok(daw_audio_core_configure_synth(core, 1, &state), "the new fields validate");
  for (const auto corrupt : {+[](daw_audio_synth_state &s) { s.lfo_waveform = 7; }, +[](daw_audio_synth_state &s) { s.lfo_division = 16; },
         +[](daw_audio_synth_state &s) { s.velocity_floor = 1.5F; }, +[](daw_audio_synth_state &s) { s.mod_source[1] = 4; },
         +[](daw_audio_synth_state &s) { s.mod_destination[2] = 11; }, +[](daw_audio_synth_state &s) { s.mod_amount[0] = -1.5F; }}) {
    daw_audio_synth_state bad = state;
    corrupt(bad);
    check(daw_audio_core_configure_synth(core, 1, &bad) != DAW_AUDIO_CORE_OK, "an out-of-range field is refused");
  }
  daw_audio_core_destroy(core);
}

}  // namespace

int main(int argc, char **argv) {
  const char *group = argc > 1 ? argv[1] : "";
  const auto is = [group](const char *name) { return std::strcmp(group, name) == 0; };
  if (is("amp-lfo")) amp_lfo_never_exceeds_the_unmodulated_peak();
  else if (is("rate")) rate_is_accurate_over_ten_seconds();
  else if (is("sync")) sync_follows_the_tempo();
  else if (is("random")) random_waveforms_are_deterministic();
  else if (is("matrix")) {
    velocity_moves_the_cutoff();
    every_source_moves_a_destination();
    matrix_applies_per_voice();
    matrix_stays_in_range();
  } else if (is("velocity")) velocity_response();
  else if (is("lfo-phase")) {
    retrigger_restarts_the_lfo();
    publication_keeps_the_lfo_phase();
  } else if (is("wire")) wire_layout();
  else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
