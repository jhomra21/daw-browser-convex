// DSP harness groups for the synth: velocity-0 note-ons, envelope times of 0, all-sound-off during a sustain and steals while the
// voices sum past full scale. Everything runs through the public C API of the core (see synth_test_rig.h).
#include "synth_test_rig.h"

#include <cstring>

namespace harness {
int run_synth_group(const char *group);
}

namespace {

// The largest difference between neighbouring samples in [from, to).
double largest_step(const std::vector<float> &signal, size_t from, size_t to) {
  double largest = 0.0;
  for (size_t index = from; index < to; ++index) largest = std::max(largest, static_cast<double>(std::fabs(signal[index + 1] - signal[index])));
  return largest;
}

void report(const char *what, double measured, double limit, bool ok) {
  std::printf("%s %s = %.6f (limit %.6f)\n", ok ? "PASS" : "FAIL", what, measured, limit);
  if (!ok) ++failures;
}

// The same sine, held, then something that ends or fades it: the step the end makes, next to the steepest step the tone itself makes.
void report_step(const char *what, const std::vector<float> &signal, size_t from, size_t to, size_t steady_from, size_t steady_to, double allowed) {
  const double steady = largest_step(signal, steady_from, steady_to);
  const double step = largest_step(signal, from, to);
  char label[160];
  std::snprintf(label, sizeof(label), "%s: largest step over %.2fx the tone's (%.5f)", what, allowed, steady);
  report(label, step, allowed * steady, step <= allowed * steady);
}

constexpr uint32_t kSustainFrame = 12000;

// A frame a quarter period past the sustain frame, where a sine that started at phase 0 is at its crest: an abrupt end is worth its whole level there.
uint32_t crest_frame(double hz) { return kSustainFrame + static_cast<uint32_t>(std::lround(kRate / hz / 4.0)); }

// A note-on with velocity 0 is a note-off (MIDI 1.0). The core takes the events as they arrive from clips and hosts.
void velocity_zero() {
  daw_audio_synth_state synth = base_synth();
  {
    Rig rig(synth, 4);
    rig.note_on(1, 69, 0);
    rig.note_on(1, 69, kSustainFrame, 0.0F);
    rig.run(30000);
    const double held = rms(rig.left, 6000, 2400);
    const double after = rms(rig.left, 26000, 2400);
    report("velocity-0 note-on releases the held note: level after the release (relative to the sustain)", after / held, 1.0e-3, after < 1.0e-3 * held);
  }
  {
    // A velocity-0 note-on for a note nobody holds must not take a voice: with one voice it would steal the sounding note.
    Rig rig(synth, 1);
    rig.note_on(1, 69, 0);
    rig.note_on(2, 72, kSustainFrame, 0.0F);
    rig.run(30000);
    const double held = rms(rig.left, 6000, 2400);
    const double after = rms(rig.left, 26000, 2400);
    report("velocity-0 note-on of a note nobody holds leaves the sounding note alone (level relative to the sustain)", after / held, 0.99, after > 0.99 * held);
  }
}

// An envelope time of 0 must still be a ramp. 2 ms is the shortest that keeps a 110 Hz tone's release within 1.25x of its own slope
// (1 ms gives 1.5x there); the decay is measured from a slow attack, whose own ramp would otherwise be in the window.
void envelope_floor() {
  for (const uint32_t note : {45U, 69U}) {
    const double hz = 440.0 * std::pow(2.0, (static_cast<double>(note) - 69.0) / 12.0);
    char label[128];
    {
      daw_audio_synth_state synth = base_synth();
      synth.amp_release_ms = 0.0F;
      synth.amp_sustain = 0.5F;
      Rig rig(synth, 4);
      const uint32_t off = crest_frame(hz);
      rig.note_on(1, note, 0);
      rig.note_off(1, note, off);
      rig.run(16000);
      std::snprintf(label, sizeof(label), "%.0f Hz, release 0 ms", hz);
      report_step(label, rig.left, off - 2, off + 1500, 4000, kSustainFrame - 100, 1.25);
    }
    {
      daw_audio_synth_state synth = base_synth();
      synth.amp_attack_ms = 20.0F;
      synth.amp_decay_ms = 0.0F;
      synth.amp_sustain = 0.5F;
      Rig rig(synth, 4);
      rig.note_on(1, note, 0);
      rig.run(8000);
      const double steady = 2.0 * kPi * hz / kRate;
      const double step = largest_step(rig.left, 900, 2400);
      std::snprintf(label, sizeof(label), "%.0f Hz, decay 0 ms: largest step over 1.25x a full-level tone's (%.5f)", hz, steady);
      report(label, step, 1.25 * steady, step <= 1.25 * steady);
    }
  }
}

// All Sound Off is a panic and the sound must stop, but it stops over a few milliseconds, not in one sample.
void all_sound_off() {
  constexpr uint32_t kAllSoundOff = 104;
  daw_audio_synth_state synth = base_synth();
  synth.amp_release_ms = 2000.0F;
  Rig rig(synth, 4);
  rig.note_on(1, 69, 0);
  const uint32_t off = crest_frame(440.0);
  rig.control(kAllSoundOff, 0, off, 0.0F);
  rig.run(20000);
  report_step("all sound off during a sustain", rig.left, off - 2, off + 480, 4000, kSustainFrame - 100, 1.25);
  const double after = rms(rig.left, 14000, 2400);
  report("all sound off still stops the sound (level 40 ms later, absolute)", after, 1.0e-6, after < 1.0e-6);
}

// Four full-level voices of a low sine sum to four times full scale; a fifth note steals one of them at the crest. The victim fades over
// 5 ms instead of stopping, so the step stays within the sum's own slope, and nothing goes non-finite.
void steal_under_saturation() {
  daw_audio_synth_state synth = base_synth();
  synth.amp_attack_ms = 0.0F;
  Rig rig(synth, 4);
  for (uint32_t note = 0; note < 4; ++note) rig.note_on(note + 1, 33, 0);
  const uint32_t steal = 9600 + static_cast<uint32_t>(std::lround(kRate / 55.0 / 4.0));
  rig.note_on(100, 33, steal);
  rig.run(19200);
  bool finite = true;
  for (const float sample : rig.left) finite = finite && std::isfinite(sample);
  report("a voice stolen from four full-level voices: output finite", finite ? 1.0 : 0.0, 1.0, finite);
  report_step("a voice stolen from four full-level voices", rig.left, steal - 2, steal + 480, 4000, steal - 100, 1.25);
}

}  // namespace

namespace harness {
int run_synth_group(const char *group) {
  if (std::strcmp(group, "synth-velocity-zero") == 0) velocity_zero();
  else if (std::strcmp(group, "synth-envelope-floor") == 0) envelope_floor();
  else if (std::strcmp(group, "synth-all-sound-off") == 0) all_sound_off();
  else if (std::strcmp(group, "synth-steal-saturation") == 0) steal_under_saturation();
  else return -1;
  return failures;
}
}  // namespace harness
