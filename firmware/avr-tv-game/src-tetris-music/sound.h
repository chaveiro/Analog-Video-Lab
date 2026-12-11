#ifndef _SOUND_H_
#define _SOUND_H_

// Game Boy style sound for the AVR TV Game: two pulse voices, a wave voice and a noise voice, mixed into a 5-bit
// R-2R DAC on PB1-PB5 (PB1 = LSB). The video interrupt (tvtext/driver.S) renders samples on the lines it does
// not draw into a 256-byte ring at SND_RING and sends one to the DAC every TV line, sync lines included (15,625 Hz); the sequencer
// (sound_frame) runs once a frame, at the end of the field, with interrupts enabled.

// The sample ring: the top 256 bytes of the ATmega168's RAM (the stack starts below it, see the Makefile).
#define SND_RING      0x0400

// Synth registers (snd_regs), offsets shared with driver.S.
#define SND_VOICE     6      // Bytes per voice: phase (2), increment (2), duty / mode, volume.
#define SND_PHASE     0
#define SND_INC       2
#define SND_DUTY      4      // Pulse: the output is high while the phase's high byte is below it. Noise: 7-bit LFSR if not 0.
#define SND_VOL       5      // 0..15.
#define SND_PULSE1    0
#define SND_PULSE2    6
#define SND_WAVE      12
#define SND_NOISE     18
#define SND_LFSR      24     // Noise shift register (15 bits).
#define SND_WAVE_PTR  26     // The wave voice's 32 samples (0..15, volume applied): flash address.
#define SND_READ      28     // Ring: next sample to send.
#define SND_WRITE     29     // Ring: next sample to render.
#define SND_VSYNC     30     // Ring flags: SND_RING_FULL, SND_PENDING.
#define SND_RING_FULL 0x80
#define SND_PENDING   0x40   // A line found the ring empty: the next rendered sample goes to the DAC at once.
#define SND_SIZE      31

// PORTB bits of the DAC.
#define SND_DAC_MASK  0x3E

#ifndef __ASSEMBLER__

#include <stdint.h>

typedef struct {
	uint16_t phase;
	uint16_t inc;
	uint8_t duty;
	uint8_t vol;
} snd_voice_t;

typedef struct {
	snd_voice_t voice[4];
	uint16_t lfsr;
	const uint8_t* wave;
	uint8_t read;
	uint8_t write;
	uint8_t vsync;
} snd_regs_t;

extern volatile snd_regs_t snd_regs;

// Songs.
#define MUSIC_A        0
#define MUSIC_B        1
#define MUSIC_C        2
#define MUSIC_GAME_OVER 3
#define MUSIC_OFF      0xFF

// Sound effects.
#define SFX_NONE       0
#define SFX_MOVE       1
#define SFX_ROTATE     2
#define SFX_LOCK       3
#define SFX_LINE       4
#define SFX_TETRIS     5
#define SFX_LEVEL_UP   6
#define SFX_GAME_OVER  7
#define SFX_SELECT     8

// Sets up the DAC pins (call before tvtext_init).
void sound_init(void);
// Starts a song (MUSIC_A..MUSIC_GAME_OVER) or stops the music (MUSIC_OFF), at the next frame.
void sound_music(uint8_t song);
// Plays a sound effect over the music, at the next frame.
void sound_sfx(uint8_t sfx);
// 1 while a sound effect or a song that does not loop (game over) is playing.
uint8_t sound_busy(void);
// The sequencer: called by the video interrupt once a frame (interrupts enabled).
void sound_frame(void);

#endif

#endif
