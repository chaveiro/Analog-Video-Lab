// Sound for the AVR TV Game: a Game Boy style sequencer (two pulse voices, a wave voice, a noise voice) driving the
// synth registers that the video interrupt renders (see sound.h and tvtext/driver.S).

#include <avr/io.h>
#include <avr/pgmspace.h>

#include "sound.h"

volatile snd_regs_t snd_regs;

// A song (music_data.h, written by tools/music.py from music/*.txt): note lengths in frames, one byte stream per
// voice, the patterns they call.
typedef struct {
	uint8_t lengths[16];
	const uint8_t* voice[4];
	const uint8_t* const* patterns;
} song_t;

// Stream bytes.
#define EV_REST      0x60 // Silence for the current length.
#define EV_LENGTH    0x70 // + index: the length of the next events.
#define EV_INSTR     0x80 // + index: the instrument of the next notes.
#define EV_CALL_SHORT 0xA0 // + pattern index 0-31: play it, then come back.
#define EV_CALL      0xF0 // Pattern index follows (32 and up).
#define EV_RETURN    0xF1
#define EV_LOOP      0xF2 // Back to the voice's start.
#define EV_STOP      0xF3 // The voice ends (songs that do not loop).
// Below EV_REST: a note (0 = C2) for the current length; on the noise voice, a drum.

#include "music_data.h"

// Instruments (the text files' @n). Pulse voices: duty (phase high byte threshold), envelope (Game Boy NRx2 style:
// start volume in the high nibble, bit 3 = up, bits 0-2 = frames per step, 0 = none), frames of silence before the next
// event (0: legato). Wave voice: wave (index in waves).
typedef struct { uint8_t duty; uint8_t env; uint8_t cut; } instrument_t;
static const instrument_t instruments[] PROGMEM = {
	{ 128, 0xA4, 0 }, // @0 lead, square
	{  64, 0x94, 0 }, // @1 lead, 25 %
	{  64, 0x62, 1 }, // @2 short chord stab
	{ 128, 0x57, 0 }, // @3 soft pad
	{   0, 0x00, 1 }, // @4 wave bass, triangle
	{   1, 0x00, 1 }, // @5 wave bass, rounded square, half volume
	{   2, 0x00, 0 }, // @6 wave lead, saw, half volume
	{ 128, 0xB6, 0 }, // @7 long lead, square
};

// Waves of the wave voice, 32 samples of 0..15 with the volume applied (read by the video interrupt).
static const uint8_t waves[][32] PROGMEM = {
	{ 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0 },
	{ 4, 6, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 6, 4, 3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3 },
	{ 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 6, 6, 7, 7, 7, 7 },
};

// Drums on the noise voice (the text files' k s h o t): shift register clock (phase increment), envelope, 7-bit mode.
typedef struct { uint16_t inc; uint8_t env; uint8_t short_mode; } drum_t;
static const drum_t drums[] PROGMEM = {
	{  3000, 0x71, 0 }, // k: kick (low rumble, 7 frames)
	{ 30000, 0x61, 0 }, // s: snare (6 frames)
	{ 65535, 0x31, 0 }, // h: closed hat (3 frames)
	{ 65535, 0x42, 0 }, // o: open hat (8 frames)
	{ 24000, 0x51, 1 }, // t: metallic tom (5 frames)
};

// Sound effects: up to two tracks, on the second pulse voice and the noise voice (the melody keeps its voice).
// Pulse steps: frames, note (0 = C2), increment change per frame (x 4), envelope, duty; noise steps: frames, shift
// register clock (high byte of the increment), -, envelope, 7-bit mode. frames = 0 ends the track.
typedef struct { uint8_t frames; uint8_t note; int8_t sweep; uint8_t env; uint8_t duty; } sfx_step_t;
typedef struct { const sfx_step_t* pulse; const sfx_step_t* noise; } sfx_t;

static const sfx_step_t sfx_move[] PROGMEM = { { 2, 57, 0, 0x61, 128 }, { 0 } };
static const sfx_step_t sfx_rotate[] PROGMEM = { { 2, 52, 0, 0x71, 64 }, { 2, 57, 0, 0x71, 64 }, { 0 } };
static const sfx_step_t sfx_lock[] PROGMEM = { { 6, 0x20, 0, 0xA1, 0 }, { 0 } };
static const sfx_step_t sfx_line[] PROGMEM = { { 16, 36, 24, 0xB2, 128 }, { 0 } };
static const sfx_step_t sfx_line_noise[] PROGMEM = { { 12, 0xC0, 0, 0x71, 0 }, { 0 } };
static const sfx_step_t sfx_tetris[] PROGMEM = {
	{ 3, 36, 0, 0xC0, 128 }, { 3, 40, 0, 0xC0, 128 }, { 3, 43, 0, 0xC0, 128 }, { 3, 48, 0, 0xC0, 128 },
	{ 3, 52, 0, 0xC0, 128 }, { 3, 55, 0, 0xC0, 128 }, { 16, 60, 0, 0xC2, 128 }, { 0 } };
static const sfx_step_t sfx_tetris_noise[] PROGMEM = { { 24, 0xFF, 0, 0xA3, 0 }, { 0 } };
static const sfx_step_t sfx_level_up[] PROGMEM = {
	{ 4, 43, 0, 0xA0, 64 }, { 4, 48, 0, 0xA0, 64 }, { 4, 52, 0, 0xA0, 64 }, { 12, 55, 0, 0xA2, 64 }, { 0 } };
static const sfx_step_t sfx_game_over[] PROGMEM = { { 50, 45, -6, 0xC5, 128 }, { 0 } };
static const sfx_step_t sfx_game_over_noise[] PROGMEM = { { 40, 0x30, 0, 0xC4, 0 }, { 0 } };
static const sfx_step_t sfx_select[] PROGMEM = { { 3, 48, 0, 0x81, 64 }, { 3, 55, 0, 0x81, 64 }, { 0 } };

static const sfx_t sfx_table[] PROGMEM = {
	{ 0, 0 },
	{ sfx_move, 0 },
	{ sfx_rotate, 0 },
	{ 0, sfx_lock },
	{ sfx_line, sfx_line_noise },
	{ sfx_tetris, sfx_tetris_noise },
	{ sfx_level_up, 0 },
	{ sfx_game_over, sfx_game_over_noise },
	{ sfx_select, 0 },
};

// Envelope (Game Boy NRx2 style), stepped once a frame.
typedef struct { uint8_t vol; uint8_t env; uint8_t timer; } envelope_t;

static void envelope_start(envelope_t* e, uint8_t env) {
	e->env = env;
	e->vol = env >> 4;
	e->timer = env & 7;
}

static void envelope_step(envelope_t* e) {
	if (!(e->env & 7) || --e->timer) return;
	e->timer = e->env & 7;
	if (e->env & 8) {
		if (e->vol < 15) ++e->vol;
	} else if (e->vol) {
		--e->vol;
	}
}

// A song's voice.
typedef struct {
	const uint8_t* pc;
	const uint8_t* ret;     // Where a pattern returns (0: not in a pattern).
	uint8_t wait;           // Frames left of the current event.
	uint8_t cut;            // Frames left before the note stops (0: none).
	uint8_t length;         // Frames of the next events.
	uint8_t instrument;
	uint8_t playing;
	envelope_t envelope;
	uint16_t inc;
	uint8_t duty;
} track_t;

static track_t tracks[4];
static uint8_t song = MUSIC_OFF;

// A sound effect track.
typedef struct {
	const sfx_step_t* step;
	uint8_t wait;
	envelope_t envelope;
	uint16_t inc;
	int8_t sweep;
	uint8_t duty;
} sfx_track_t;

static sfx_track_t sfx_pulse, sfx_noise;

// Requests from the game (single bytes: the sequencer runs in the video interrupt).
static volatile uint8_t music_request = 0xFE;
static volatile uint8_t sfx_request = SFX_NONE;
static volatile uint8_t busy;

#define NO_REQUEST 0xFE

void sound_init(void) {
	DDRB |= SND_DAC_MASK;
	snd_regs.read = 0;
	snd_regs.write = 0;
	// SRAM starts at zero, so read/write 0 with the full flag represents 256 silent startup samples.
	snd_regs.vsync = SND_RING_FULL;
	snd_regs.lfsr = 0x7FFF;
}

void sound_music(uint8_t which) {
	music_request = which;
}

void sound_sfx(uint8_t which) {
	sfx_request = which;
}

uint8_t sound_busy(void) {
	return busy || music_request != NO_REQUEST || sfx_request != SFX_NONE;
}

static void load_wave(uint8_t instrument) {
	snd_regs.wave = waves[pgm_read_byte(&instruments[instrument].duty)];
}

static void start_song(uint8_t which) {
	song = which;
	for (uint8_t v = 0; v < 4; ++v) {
		track_t* t = &tracks[v];
		t->playing = which != MUSIC_OFF;
		t->envelope.vol = 0;
		t->envelope.env = 0;
		t->cut = 0;
		t->wait = 0;
		t->ret = 0;
		if (t->playing) {
			t->pc = (const uint8_t*)pgm_read_word(&songs[which].voice[v]);
			t->length = pgm_read_byte(&songs[which].lengths[0]);
			t->instrument = 0;
		}
	}
}

// Reads a voice's stream up to its next note or rest.
static void next_event(uint8_t v) {
	track_t* t = &tracks[v];
	for (;;) {
		uint8_t b = pgm_read_byte(t->pc++);
		if (b < EV_REST) {
			t->wait = t->length;
			uint8_t cut = pgm_read_byte(&instruments[t->instrument].cut);
			// Counted down from this frame: silent for the last `cut` frames (0: legato).
			t->cut = cut && t->length > cut ? t->length - cut + 1 : 0;
			if (v == 3) {
				const drum_t* drum = &drums[b];
				t->inc = pgm_read_word(&drum->inc);
				t->duty = pgm_read_byte(&drum->short_mode);
				envelope_start(&t->envelope, pgm_read_byte(&drum->env));
				if (!sfx_noise.step) snd_regs.lfsr = 0x7FFF;
			} else {
				t->inc = pgm_read_word(&note_inc[b]);
				if (v == 2) {
					load_wave(t->instrument);
					t->envelope.vol = 1;
				} else {
					t->duty = pgm_read_byte(&instruments[t->instrument].duty);
					envelope_start(&t->envelope, pgm_read_byte(&instruments[t->instrument].env));
				}
			}
			return;
		} else if (b == EV_REST) {
			t->wait = t->length;
			t->cut = 0;
			t->envelope.vol = 0;
			t->envelope.env = 0;
			return;
		} else if ((b & 0xF0) == EV_LENGTH) {
			t->length = pgm_read_byte(&songs[song].lengths[b & 15]);
		} else if ((b & 0xF0) == EV_INSTR) {
			t->instrument = b & 15;
		} else if (b == EV_CALL || (b & 0xE0) == EV_CALL_SHORT) {
			uint8_t pattern = b == EV_CALL ? pgm_read_byte(t->pc++) : b & 31;
			t->ret = t->pc;
			const uint8_t* const* patterns = (const uint8_t* const*)pgm_read_word(&songs[song].patterns);
			t->pc = (const uint8_t*)pgm_read_word(&patterns[pattern]);
		} else if (b == EV_RETURN) {
			t->pc = t->ret;
			t->ret = 0;
		} else if (b == EV_LOOP) {
			t->pc = (const uint8_t*)pgm_read_word(&songs[song].voice[v]);
		} else {
			t->playing = 0;
			t->envelope.vol = 0;
			return;
		}
	}
}

static void step_track(uint8_t v) {
	track_t* t = &tracks[v];
	if (!t->playing) return;
	if (t->wait == 0) {
		next_event(v);
	} else if (v != 2) {
		envelope_step(&t->envelope);
	}
	if (t->cut && --t->cut == 0) t->envelope.vol = 0;
	if (t->wait) --t->wait;
}

static void start_sfx_step(sfx_track_t* s, uint8_t noise) {
	s->wait = pgm_read_byte(&s->step->frames);
	if (!s->wait) {
		s->step = 0;
		return;
	}
	uint8_t note = pgm_read_byte(&s->step->note);
	s->inc = noise ? (uint16_t)note << 8 : pgm_read_word(&note_inc[note]);
	s->sweep = pgm_read_byte(&s->step->sweep);
	s->duty = pgm_read_byte(&s->step->duty);
	envelope_start(&s->envelope, pgm_read_byte(&s->step->env));
	if (noise) snd_regs.lfsr = 0x7FFF;
}

static void step_sfx(sfx_track_t* s, uint8_t noise) {
	if (!s->step) return;
	if (--s->wait == 0) {
		++s->step;
		start_sfx_step(s, noise);
		return;
	}
	envelope_step(&s->envelope);
	s->inc += (int16_t)s->sweep * 4;
}

static void write_voice(uint8_t v, uint16_t inc, uint8_t duty, uint8_t vol) {
	volatile snd_voice_t* voice = &snd_regs.voice[v];
	voice->inc = inc;
	voice->duty = duty;
	voice->vol = vol;
}

void sound_frame(void) {
	uint8_t request = music_request;
	if (request != NO_REQUEST) {
		music_request = NO_REQUEST;
		start_song(request);
	}
	request = sfx_request;
	if (request != SFX_NONE) {
		sfx_request = SFX_NONE;
		sfx_pulse.step = (const sfx_step_t*)pgm_read_word(&sfx_table[request].pulse);
		sfx_noise.step = (const sfx_step_t*)pgm_read_word(&sfx_table[request].noise);
		if (sfx_pulse.step) start_sfx_step(&sfx_pulse, 0);
		if (sfx_noise.step) start_sfx_step(&sfx_noise, 1);
	} else {
		step_sfx(&sfx_pulse, 0);
		step_sfx(&sfx_noise, 1);
	}

	uint8_t playing = 0;
	for (uint8_t v = 0; v < 4; ++v) {
		step_track(v);
		playing |= tracks[v].playing;
	}

	write_voice(0, tracks[0].inc, tracks[0].duty, tracks[0].envelope.vol);
	if (sfx_pulse.step) {
		write_voice(1, sfx_pulse.inc, sfx_pulse.duty, sfx_pulse.envelope.vol);
	} else {
		write_voice(1, tracks[1].inc, tracks[1].duty, tracks[1].envelope.vol);
	}
	snd_regs.voice[2].inc = tracks[2].inc;
	snd_regs.voice[2].vol = tracks[2].envelope.vol;
	if (sfx_noise.step) {
		write_voice(3, sfx_noise.inc, sfx_noise.duty, sfx_noise.envelope.vol);
	} else {
		write_voice(3, tracks[3].inc, tracks[3].duty, tracks[3].envelope.vol);
	}

	// Songs that loop keep playing; the game over song ends.
	busy = sfx_pulse.step || sfx_noise.step || (playing && song == MUSIC_GAME_OVER);
}
