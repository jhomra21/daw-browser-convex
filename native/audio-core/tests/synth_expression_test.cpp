// Synth expression (acceptance S8 (f)): global and per-note pitch bend with a range, Note PB, Transpose, Mod wheel, Pressure and Slide as
// matrix sources, sample accuracy and block independence, voices of a unison note, publication and locate, and the wire layout.
// Everything runs through the public C API of the core, one ctest per group (argv[1]).
#include "synth_test_rig.h"

#include <cstddef>
#include <cstring>
#include <span>

namespace {

constexpr uint32_t kA4 = 69;  // 440 Hz
constexpr double kA4Hz = 440.0;

daw_audio_synth_state tone_synth() {
  daw_audio_synth_state synth = base_synth();
  synth.amp_sustain = 1.0F;
  synth.pitch_bend_range = 2.0F;
  synth.note_pitch_bend = 1;
  return synth;
}

// The peak of one steady sine in a window, or 0 when there is not exactly one.
double peak_hz(const std::vector<float> &signal, size_t from, size_t size = 16384) {
  const std::vector<double> peaks = spectral_peaks(signal, from, size);
  return peaks.size() == 1 ? peaks[0] : 0.0;
}

void slot(daw_audio_synth_state &synth, uint32_t index, uint32_t source, uint32_t destination, float amount) {
  synth.mod_source[index] = source;
  synth.mod_destination[index] = destination;
  synth.mod_amount[index] = amount;
}

// ---- Pitch bend ------------------------------------------------------------------------------------------------------------------

// S8 (f): a full bend with a 2 st range moves the peak of a sine by 200 ct (+-2).
void bend_shifts_the_peak() {
  struct Case { float range; float bend; double expected_cents; };
  for (const Case test : {Case{2.0F, 1.0F, 200.0}, Case{2.0F, -1.0F, -200.0}, Case{2.0F, 0.5F, 100.0}, Case{12.0F, 1.0F, 1200.0},
         Case{0.0F, 1.0F, 0.0}, Case{48.0F, -1.0F, -4800.0}}) {
    daw_audio_synth_state synth = tone_synth();
    synth.pitch_bend_range = test.range;
    Rig rig(synth, 4);
    rig.note_on(1, kA4 + (test.bend < 0 && test.range > 40.0F ? 36U : 0U), 0);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 30000, test.bend);
    rig.run(30000 + 8000 + 16384);
    const double reference = 440.0 * std::pow(2.0, (static_cast<double>(kA4 + (test.bend < 0 && test.range > 40.0F ? 36U : 0U)) - 69.0) / 12.0);
    const double before = peak_hz(rig.left, 8000);
    const double after = peak_hz(rig.left, 30000 + 4000);
    char name[128];
    std::snprintf(name, sizeof(name), "range %.0f bend %.1f: before the event the note is unbent", test.range, test.bend);
    check(before != 0.0 && std::fabs(cents(before, reference)) <= 2.0, name, before != 0.0 ? cents(before, reference) : 1e9, 0.0);
    std::snprintf(name, sizeof(name), "range %.0f bend %.1f: the peak moves by %.0f ct", test.range, test.bend, test.expected_cents);
    check(after != 0.0 && std::fabs(cents(after, before) - test.expected_cents) <= 2.0, name, after != 0.0 ? cents(after, before) : 1e9, test.expected_cents);
  }
}

// S8 (f): the frequency step lands within 1 sample of the event frame, whatever the block size and where the event falls in its block.
void bend_lands_on_its_frame() {
  const uint32_t frames = 12000;
  Rig reference(tone_synth(), 4, 128);
  reference.note_on(1, kA4, 0);
  reference.run(frames);
  for (const uint32_t block : {64U, 128U, 1000U, 4096U}) {
    for (const uint32_t event_frame : {5037U, 5120U, 5119U, 5121U, 4096U, 4095U, 6000U}) {
      Rig rig(tone_synth(), 4, block);
      rig.note_on(1, kA4, 0);
      rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, event_frame, 1.0F);
      rig.run(frames);
      size_t first_difference = frames;
      for (size_t index = 0; index < frames; ++index) {
        if (std::fabs(rig.left[index] - reference.left[index]) > 1e-6F) {
          first_difference = index;
          break;
        }
      }
      char name[160];
      std::snprintf(name, sizeof(name), "block %u, event at %u: the output departs from the unbent one within 1 sample of the frame", block, event_frame);
      check(first_difference >= event_frame && first_difference <= event_frame + 1, name, static_cast<double>(first_difference), static_cast<double>(event_frame));
      // And what follows is the bent pitch: the zero-crossing spacing of a later stretch is that of 440 Hz * 2^(2/12).
      const std::vector<double> crossings = upward_crossings(rig.left, event_frame + 400, frames);
      if (crossings.size() > 10) {
        const double hz = static_cast<double>(crossings.size() - 1) / (crossings.back() - crossings.front());
        std::snprintf(name, sizeof(name), "block %u, event at %u: the pitch after the step is the bent pitch", block, event_frame);
        check(std::fabs(cents(hz, kA4Hz * std::pow(2.0, 2.0 / 12.0))) < 3.0, name, cents(hz, kA4Hz * std::pow(2.0, 2.0 / 12.0)), 0.0);
      }
    }
  }
}

// Every block size renders the same bytes, and a bend of 0 changes nothing at all: an old project sounds the same.
void blocks_and_neutral_bend() {
  const auto render = [](uint32_t block, bool with_neutral_events) {
    daw_audio_synth_state synth = tone_synth();
    synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
    synth.strength = 0.5F;
    Rig rig(synth, 8, block);
    rig.note_on(1, 60, 0);
    rig.note_on(2, 67, 700);
    if (with_neutral_events) {
      rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 100, 0.0F);
      rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 2, 900, 0.0F);
      rig.control(DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL, 0, 1000, 0.0F);
      rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE, 1, 1100, 0.0F);
      rig.control(DAW_AUDIO_INSTRUMENT_EVENT_SLIDE, 0, 1200, 0.0F);
    }
    rig.run(9000);
    return rig.left;
  };
  const std::vector<float> plain = render(128, false);
  check(largest_difference(plain, render(128, true), 0) == 0.0, "neutral expression events change nothing", largest_difference(plain, render(128, true), 0), 0.0);
  const auto bent = [](uint32_t block) {
    Rig rig(tone_synth(), 4, block);
    rig.note_on(1, kA4, 0);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 1000, 0.37F);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 1, 2048, -0.6F);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 2049, 0.9F);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 8191, -0.2F);
    rig.run(12000);
    return rig.left;
  };
  const std::vector<float> reference = bent(128);
  for (const uint32_t block : {1U, 64U, 1000U, 4096U}) {
    const double difference = largest_difference(reference, bent(block), 0);
    check(difference == 0.0, "the bend is the same in every block size, none dropped at a block edge", difference, 0.0);
  }
}

// A bend of the instrument reaches every sub-voice of a Unison note, and a note that starts later is already bent.
void global_bend_reaches_every_voice() {
  daw_audio_synth_state synth = tone_synth();
  synth.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
  synth.strength = 1.0F;
  Rig rig(synth, 8);
  rig.note_on(1, 69, 0);
  rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 40000, 1.0F);
  rig.note_on(2, 81, 60000);
  rig.run(60000 + 40000);
  const std::vector<double> before = spectral_peaks(rig.left, 10000, 32768);
  const std::vector<double> after = spectral_peaks(rig.left, 45000, 32768);
  check(before.size() == 4 && after.size() == 4, "a Unison note shows four peaks before and after the bend", static_cast<double>(after.size()), 4.0);
  if (before.size() == 4 && after.size() == 4) {
    for (size_t index = 0; index < 4; ++index) {
      check(std::fabs(cents(after[index], before[index]) - 200.0) <= 2.0, "every sub-voice moves by the bend", cents(after[index], before[index]), 200.0);
    }
  }
  const double late = peak_hz(rig.left, 60000 + 20000, 8192);
  // Two notes sound: the late A5 (880 Hz bent) and the first note's four voices; the late one is the loudest-peak neighbour above 880 Hz * 1.12.
  const std::vector<double> peaks = spectral_peaks(rig.left, 60000 + 20000, 65536);
  bool found = false;
  for (const double peak : peaks) found = found || std::fabs(cents(peak, 880.0 * std::pow(2.0, 2.0 / 12.0))) <= 3.0;
  check(found, "a note that starts after the bend starts bent", late, 880.0 * std::pow(2.0, 2.0 / 12.0));
}

// ---- Per-note bend ---------------------------------------------------------------------------------------------------------------

void per_note_bend_moves_only_its_note() {
  Rig rig(tone_synth(), 4);
  rig.note_on(1, 57, 0);  // 220 Hz
  rig.note_on(2, 69, 0);  // 440 Hz
  rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 1, 30000, 1.0F);
  rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 99, 30000, -1.0F);  // a note that is not sounding: ignored
  rig.note_off(1, 57, 60000);
  rig.note_on(3, 57, 70000);  // the same pitch again: its own note, not bent
  rig.run(70000 + 30000);
  const std::vector<double> before = spectral_peaks(rig.left, 8000, 16384);
  const std::vector<double> bent = spectral_peaks(rig.left, 36000, 16384);
  check(before.size() == 2 && bent.size() == 2, "two notes, two peaks", static_cast<double>(bent.size()), 2.0);
  if (before.size() == 2 && bent.size() == 2) {
    check(std::fabs(cents(bent[0], before[0]) - 200.0) <= 2.0, "the bent note moves by the bend", cents(bent[0], before[0]), 200.0);
    check(std::fabs(cents(bent[1], before[1])) <= 2.0, "the other note stays put", cents(bent[1], before[1]), 0.0);
  }
  const std::vector<double> later = spectral_peaks(rig.left, 78000, 16384);
  check(later.size() >= 1 && std::fabs(cents(later[0], before[0])) <= 2.0, "a later note of the same pitch is not bent", later.empty() ? 1e9 : cents(later[0], before[0]), 0.0);
}

// Note PB off: a note's own bend is ignored, the instrument's bend still moves it.
void note_pb_toggle() {
  for (const uint32_t note_pb : {0U, 1U}) {
    daw_audio_synth_state synth = tone_synth();
    synth.note_pitch_bend = note_pb;
    Rig rig(synth, 4);
    rig.note_on(1, kA4, 0);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 1, 20000, 1.0F);
    rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 50000, 0.5F);
    rig.run(50000 + 20000);
    const double before = peak_hz(rig.left, 6000);
    const double own = peak_hz(rig.left, 24000);
    const double both = peak_hz(rig.left, 54000);
    char name[128];
    std::snprintf(name, sizeof(name), "Note PB %u: the note's own bend", note_pb);
    check(std::fabs(cents(own, before) - (note_pb != 0 ? 200.0 : 0.0)) <= 2.0, name, cents(own, before), note_pb != 0 ? 200.0 : 0.0);
    // With Note PB on the sum is a bend of 1.5, kept inside a full bend: 200 ct. Off, the instrument's 0.5 gives 100 ct.
    std::snprintf(name, sizeof(name), "Note PB %u: the instrument's bend moves the note either way", note_pb);
    check(std::fabs(cents(both, before) - (note_pb != 0 ? 200.0 : 100.0)) <= 2.0, name, cents(both, before), note_pb != 0 ? 200.0 : 100.0);
  }
}

// ---- Transpose -------------------------------------------------------------------------------------------------------------------

void transpose_shifts_every_note() {
  for (const float semitones : {12.0F, -12.0F, 7.0F, -48.0F, 48.0F}) {
    daw_audio_synth_state synth = tone_synth();
    synth.transpose_semitones = semitones;
    Rig rig(synth, 4);
    rig.note_on(1, 60, 0);
    rig.run(24000);
    const double expected = 261.6255653 * std::pow(2.0, static_cast<double>(semitones) / 12.0);
    if (expected > 20000.0 || expected < 20.0) continue;
    const double measured = peak_hz(rig.left, 6000);
    char name[96];
    std::snprintf(name, sizeof(name), "transpose %.0f st", semitones);
    check(measured != 0.0 && std::fabs(cents(measured, expected)) <= 2.0, name, measured != 0.0 ? cents(measured, expected) : 1e9, 0.0);
  }
  daw_audio_synth_state synth = tone_synth();
  synth.transpose_semitones = 0.0F;
  Rig plain(base_synth(), 4);
  Rig zero(synth, 4);
  plain.note_on(1, 60, 0);
  zero.note_on(1, 60, 0);
  plain.run(4800);
  zero.run(4800);
  check(largest_difference(plain.left, zero.left, 0) == 0.0, "transpose 0 and a range of 2 do not change the sound", largest_difference(plain.left, zero.left, 0), 0.0);
}

// ---- Matrix sources --------------------------------------------------------------------------------------------------------------

// Osc 1 Gain is the knob's value plus source x amount: with the knob at 0 the level of the sine is the source value.
daw_audio_synth_state gain_follows(uint32_t source) {
  daw_audio_synth_state synth = tone_synth();
  synth.oscillators[0].level = 0.0F;
  slot(synth, 0, source, DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_GAIN, 1.0F);
  return synth;
}

void wheel_pressure_and_slide_are_sources() {
  const std::vector<float> full = [] { Rig rig(tone_synth(), 4); rig.note_on(1, kA4, 0); rig.run(12000); return rig.left; }();
  const double full_rms = rms(full, 4800, 4800);
  for (const uint32_t source : {DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL, DAW_AUDIO_SYNTH_MOD_SOURCE_PRESSURE, DAW_AUDIO_SYNTH_MOD_SOURCE_SLIDE}) {
    const uint32_t type = source == DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL ? DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL
      : source == DAW_AUDIO_SYNTH_MOD_SOURCE_PRESSURE ? DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE : DAW_AUDIO_INSTRUMENT_EVENT_SLIDE;
    Rig silent(gain_follows(source), 4);
    silent.note_on(1, kA4, 0);
    silent.run(12000);
    check(rms(silent.left, 4800, 4800) < 1e-6, "a source at rest leaves the destination at the knob", rms(silent.left, 4800, 4800), 0.0);
    Rig half(gain_follows(source), 4);
    half.note_on(1, kA4, 0);
    half.control(type, 0, 100, 0.5F);
    half.run(12000);
    char name[96];
    std::snprintf(name, sizeof(name), "source %u at 0.5 gives half the level", source);
    check(std::fabs(rms(half.left, 4800, 4800) / full_rms - 0.5) < 0.01, name, rms(half.left, 4800, 4800) / full_rms, 0.5);
    if (source == DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL) continue;
    // Pressure and slide add the note's own value to the instrument's, kept at 1.
    Rig sum(gain_follows(source), 4);
    sum.note_on(1, kA4, 0);
    sum.control(type, 0, 100, 0.25F);
    sum.control(type, 1, 200, 0.25F);
    sum.run(12000);
    std::snprintf(name, sizeof(name), "source %u: instrument-wide 0.25 and own 0.25 make 0.5", source);
    check(std::fabs(rms(sum.left, 4800, 4800) / full_rms - 0.5) < 0.01, name, rms(sum.left, 4800, 4800) / full_rms, 0.5);
    Rig clamped(gain_follows(source), 4);
    clamped.note_on(1, kA4, 0);
    clamped.control(type, 0, 100, 0.8F);
    clamped.control(type, 1, 200, 0.8F);
    clamped.run(12000);
    std::snprintf(name, sizeof(name), "source %u is kept at 1", source);
    check(std::fabs(rms(clamped.left, 4800, 4800) / full_rms - 1.0) < 0.01, name, rms(clamped.left, 4800, 4800) / full_rms, 1.0);
  }
}

// Pressure of one note moves that note's level only, and all four sub-voices of a Unison note together.
void pressure_hits_the_right_voices() {
  Rig rig(gain_follows(DAW_AUDIO_SYNTH_MOD_SOURCE_PRESSURE), 4);
  // Two notes, 220 and 440 Hz, each at the level its own pressure gives: 0.25 and 1.
  rig.note_on(1, 57, 0);
  rig.note_on(2, 69, 0);
  rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE, 1, 100, 0.25F);
  rig.control(DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE, 2, 100, 1.0F);
  rig.run(24000);
  const auto amplitude_at = [&](double hz) {
    std::vector<std::complex<double>> data(16384);
    for (size_t n = 0; n < data.size(); ++n) {
      const double window = 0.5 - 0.5 * std::cos(2.0 * kPi * static_cast<double>(n) / static_cast<double>(data.size()));
      data[n] = window * rig.left[6000 + n] * std::polar(1.0, -2.0 * kPi * hz * static_cast<double>(n) / kRate);
    }
    std::complex<double> sum = 0.0;
    for (const auto &value : data) sum += value;
    return std::abs(sum);
  };
  const double low = amplitude_at(220.0);
  const double high = amplitude_at(440.0);
  check(std::fabs(low / high - 0.25) < 0.02, "pressure of note 1 (0.25) and note 2 (1) set their own levels", low / high, 0.25);
  daw_audio_synth_state unison = gain_follows(DAW_AUDIO_SYNTH_MOD_SOURCE_SLIDE);
  unison.voice_mode = DAW_AUDIO_SYNTH_VOICE_MODE_UNISON;
  unison.strength = 0.0F;
  Rig full(unison, 8);
  Rig quarter(unison, 8);
  for (Rig *each : {&full, &quarter}) each->note_on(1, 69, 0);
  full.control(DAW_AUDIO_INSTRUMENT_EVENT_SLIDE, 1, 100, 1.0F);
  quarter.control(DAW_AUDIO_INSTRUMENT_EVENT_SLIDE, 1, 100, 0.25F);
  full.run(12000);
  quarter.run(12000);
  check(std::fabs(rms(quarter.left, 4800, 4800) / rms(full.left, 4800, 4800) - 0.25) < 0.01, "all four sub-voices of a Unison note follow its slide", rms(quarter.left, 4800, 4800) / rms(full.left, 4800, 4800), 0.25);
}

// ---- Publication, locate and validation -----------------------------------------------------------------------------------------

void publication_and_locate() {
  Rig edited(tone_synth(), 4);
  Rig steady(tone_synth(), 4);
  for (Rig *rig : {&edited, &steady}) {
    rig->note_on(1, kA4, 0);
    rig->control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 0, 1000, 1.0F);
    rig->control(DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 1, 1000, -0.5F);
    rig->control(DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL, 0, 1000, 0.7F);
    rig->run(6000);
  }
  edited.synth.output_gain = 0.5F;
  steady.synth.output_gain = 0.5F;
  edited.commit();
  edited.run(24000);
  steady.run(24000);
  const double before = peak_hz(edited.left, 3000);
  const double after = peak_hz(edited.left, 12000);
  check(before != 0.0 && std::fabs(cents(after, before)) <= 2.0, "a publish keeps the bend of the instrument and of the note", cents(after, before), 0.0);
  check(std::fabs(cents(after, kA4Hz * std::pow(2.0, 1.0 / 12.0))) <= 3.0, "and it is the sum, kept inside a full bend: 2 st * (1 - 0.5)", cents(after, kA4Hz * std::pow(2.0, 1.0 / 12.0)), 0.0);
  // A locate returns the instrument to its own pitch and its wheel to 0: a bend or a wheel held when the transport stops does not stay.
  edited.locate();
  edited.note_on(5, kA4, edited.position + 100);
  edited.run(24000);
  const double relocated = peak_hz(edited.left, edited.left.size() - 8000 - 16384, 16384);
  check(relocated != 0.0 && std::fabs(cents(relocated, kA4Hz)) <= 2.0, "after a locate a new note is at its own pitch", relocated != 0.0 ? cents(relocated, kA4Hz) : 1e9, 0.0);
  Rig wheel(gain_follows(DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL), 4);
  wheel.control(DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL, 0, 10, 1.0F);
  wheel.run(2000);
  wheel.locate();
  wheel.note_on(7, kA4, wheel.position + 10);
  wheel.run(12000);
  check(rms(wheel.left, 2000 + 4800, 4800) < 1e-6, "the wheel is back at 0 after a locate", rms(wheel.left, 2000 + 4800, 4800), 0.0);
}

void events_are_validated() {
  Rig rig(tone_synth(), 4);
  rig.run(256);
  struct Case { uint32_t type; float value; bool valid; };
  for (const Case test : {Case{DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 1.0F, true}, Case{DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, -1.0F, true},
         Case{DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, 1.01F, false}, Case{DAW_AUDIO_INSTRUMENT_EVENT_PITCH_BEND, std::nanf(""), false},
         Case{DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL, 1.0F, true}, Case{DAW_AUDIO_INSTRUMENT_EVENT_MOD_WHEEL, -0.01F, false},
         Case{DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE, 0.0F, true}, Case{DAW_AUDIO_INSTRUMENT_EVENT_PRESSURE, 1.5F, false},
         Case{DAW_AUDIO_INSTRUMENT_EVENT_SLIDE, 0.3F, true}, Case{DAW_AUDIO_INSTRUMENT_EVENT_SLIDE, -1.0F, false},
         Case{10, 0.0F, false}}) {
    const daw_audio_instrument_event event{.node_id = 1, .note_id = 0, .sequence = ++rig.sequence, .epoch = rig.epoch, .frame_offset = 3, .type = test.type, .value = test.value};
    std::vector<float> out_left(128), out_right(128);
    float *outputs[]{out_left.data(), out_right.data()};
    const daw_audio_core_process_block request{.abi_version = DAW_AUDIO_CORE_ABI_VERSION, .frame_count = 128, .channel_count = 2,
      .outputs = outputs, .graph_revision = rig.revision, .transport_epoch = rig.epoch, .instrument_event_count = 1, .instrument_events = &event};
    const bool accepted = daw_audio_core_process(rig.core, &request) == DAW_AUDIO_CORE_OK;
    char name[96];
    std::snprintf(name, sizeof(name), "event type %u value %.2f is %s", test.type, test.value, test.valid ? "accepted" : "refused");
    check(accepted == test.valid, name, accepted, test.valid);
  }
}

// ---- Wire ------------------------------------------------------------------------------------------------------------------------

void wire_layout() {
  static_assert(sizeof(daw_audio_synth_state) == 272 && daw::audio_core_wire::kSynthStateBytes == 272);
  static_assert(offsetof(daw_audio_synth_state, mod_amount) == 248 && offsetof(daw_audio_synth_state, pitch_bend_range) == 260
    && offsetof(daw_audio_synth_state, note_pitch_bend) == 264 && offsetof(daw_audio_synth_state, transpose_semitones) == 268);
  daw_audio_synth_state state = base_synth();
  state.pitch_bend_range = 12.0F;
  state.note_pitch_bend = 0;
  state.transpose_semitones = -7.0F;
  slot(state, 0, DAW_AUDIO_SYNTH_MOD_SOURCE_MODWHEEL, DAW_AUDIO_SYNTH_MOD_DESTINATION_LP_FREQUENCY, 0.5F);
  slot(state, 1, DAW_AUDIO_SYNTH_MOD_SOURCE_PRESSURE, DAW_AUDIO_SYNTH_MOD_DESTINATION_OSC1_SHAPE, 0.5F);
  slot(state, 2, DAW_AUDIO_SYNTH_MOD_SOURCE_SLIDE, DAW_AUDIO_SYNTH_MOD_DESTINATION_MAIN_VOLUME, -0.5F);
  std::array<std::uint8_t, 272> bytes{};
  std::memcpy(bytes.data(), &state, bytes.size());
  daw_audio_synth_state decoded{};
  check(daw::audio_core_wire::DecodeSynthState(bytes, &decoded), "the 272-byte state decodes");
  check(std::memcmp(&decoded, &state, sizeof(state)) == 0, "decoding gives back every field");
  check(!daw::audio_core_wire::DecodeSynthState(std::span<const std::uint8_t>(bytes.data(), 260), &decoded), "the 260-byte state is refused");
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
  for (const auto corrupt : {+[](daw_audio_synth_state &s) { s.pitch_bend_range = 49.0F; }, +[](daw_audio_synth_state &s) { s.pitch_bend_range = -1.0F; },
         +[](daw_audio_synth_state &s) { s.note_pitch_bend = 2; }, +[](daw_audio_synth_state &s) { s.transpose_semitones = 49.0F; },
         +[](daw_audio_synth_state &s) { s.transpose_semitones = std::nanf(""); }, +[](daw_audio_synth_state &s) { s.mod_source[1] = 7; }}) {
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
  if (is("bend")) bend_shifts_the_peak();
  else if (is("frame")) bend_lands_on_its_frame();
  else if (is("blocks")) blocks_and_neutral_bend();
  else if (is("global")) global_bend_reaches_every_voice();
  else if (is("per-note")) per_note_bend_moves_only_its_note();
  else if (is("note-pb")) note_pb_toggle();
  else if (is("transpose")) transpose_shifts_every_note();
  else if (is("sources")) {
    wheel_pressure_and_slide_are_sources();
    pressure_hits_the_right_voices();
  } else if (is("publication")) publication_and_locate();
  else if (is("validation")) events_are_validated();
  else if (is("wire")) wire_layout();
  else {
    std::fprintf(stderr, "no test group named '%s'\n", group);
    return 2;
  }
  std::printf("%s: %d failed checks\n", group, failures);
  return failures == 0 ? 0 : 1;
}
