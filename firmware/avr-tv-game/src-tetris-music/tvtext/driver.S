#include <avr/io.h>
#include "tvtext.h"
#include "../sound.h"

; Sound (AVR TV Game with music): the hooks are marked "Sound:". Video timing: the syncs are PAL's widths ("PAL:"):
; 4.75 us line syncs, 27.4 us broad pulses, 2.5 us equalizing pulses (the TV measures 0.1-0.25 us less), 5 + 5 + 5
; of them (Ben Ryves's driver: 4 us,
; 28 us, 4 us, 6 + 5 + 5). The rest is his tvText driver as released.

; Registers.
#define r_font_row           r15 /* Stores a row of pixels from the font data temporarily. */
#define r_characters_left    r16 /* Stores the number of characters left to draw on a scanline. */
#define r_font_data_l        r17 /* Points to the LSB of the font data table, offset by the current scanline. */
#define r_font_data_h        r18 /* Points to the MSB of the font data table, offset by the current scanline. */
#define r_font_invert_mask   r19 /* Stores a mask used to invert the display. Set to 0x00 (normal) or 0xFF (inverted). */
; PAL: timer periods in cycles (20 per us).
#define c_broad_sync         548 /* Broad pulse: 27.4 us low (the TV measures 0.1-0.2 us less). */
#define c_broad_black         92 /* Then high to the next half line. */
#define c_half_line          640 /* Equalizing pulses come every half line (32 us). */
#define c_line              1280
#define c_active_sync         95 /* Line sync: 4.75 us. */
#define c_active_picture    1185 /* The rest of the line. */

; Variables.
.lcomm timer1_compa_handler, 2   ; Function pointer to current TIMER1_COMPA_vect handler.
.lcomm scan_region_repeat, 2     ; Used to count down display regions when rasterising.
.lcomm cursor_cell, 2            ; Pointer to the buffer cell that contains the cursor.
.lcomm cursor_char, 1            ; Character to draw in the cursor's cell.
.lcomm scanline_counter, 2       ; Refers to the current scanline.
.lcomm snd_busy, 1               ; Sound: the sequencer is running (nested in the interrupt).

#define cycles_us(us) (us)*20-1

; Sound: sends the next sample of the ring to the DAC (PB1-PB5) on every fourth vertical sync handler (about one every
; two lines, as the active lines do in active_display). Uses Y and Z.
.macro SOUND_VSYNC_OUT
	lds YL, snd_regs+SND_VSYNC
	inc YL
	sts snd_regs+SND_VSYNC, YL
	andi YL, 3
	brne 9f
	lds ZL, snd_regs+SND_READ
	lds YL, snd_regs+SND_WRITE
	cp ZL, YL
	breq 9f
	ldi ZH, hi8(SND_RING)
	ld YL, Z+
	sts snd_regs+SND_READ, ZL
	in YH, _SFR_IO_ADDR(PORTB)
	andi YH, (~SND_DAC_MASK) & 0xFF
	or YH, YL
	out _SFR_IO_ADDR(PORTB), YH
9:
.endm

; Sound: one pulse voice into the mix (r18). Y = snd_regs; uses X, r16, r17.
.macro SOUND_PULSE v
	ldd XL, Y+\v+SND_PHASE
	ldd XH, Y+\v+SND_PHASE+1
	ldd r16, Y+\v+SND_INC
	ldd r17, Y+\v+SND_INC+1
	add XL, r16
	adc XH, r17
	std Y+\v+SND_PHASE, XL
	std Y+\v+SND_PHASE+1, XH
	ldd r16, Y+\v+SND_DUTY
	cp XH, r16
	brsh 1f
	ldd r16, Y+\v+SND_VOL
	add r18, r16
1:
.endm

; Sound: the wave voice (32 samples in flash, volume applied; silent while its volume is 0). Uses Z.
.macro SOUND_WAVE
	ldd XL, Y+SND_WAVE+SND_PHASE
	ldd XH, Y+SND_WAVE+SND_PHASE+1
	ldd r16, Y+SND_WAVE+SND_INC
	ldd r17, Y+SND_WAVE+SND_INC+1
	add XL, r16
	adc XH, r17
	std Y+SND_WAVE+SND_PHASE, XL
	std Y+SND_WAVE+SND_PHASE+1, XH
	ldd r16, Y+SND_WAVE+SND_VOL
	tst r16
	breq 1f
	mov r16, XH
	lsr r16
	lsr r16
	lsr r16
	ldd ZL, Y+SND_WAVE_PTR
	ldd ZH, Y+SND_WAVE_PTR+1
	clr r17
	add ZL, r16
	adc ZH, r17
	lpm r16, Z
	add r18, r16
1:
.endm

; Sound: the noise voice: the shift register steps when the phase wraps (Game Boy style: bit 0 xor bit 1 shifted
; in at bit 14, and at bit 6 in 7-bit mode); the output is high while bit 0 is 0.
.macro SOUND_NOISE
	ldd XL, Y+SND_NOISE+SND_PHASE
	ldd XH, Y+SND_NOISE+SND_PHASE+1
	ldd r16, Y+SND_NOISE+SND_INC
	ldd r17, Y+SND_NOISE+SND_INC+1
	add XL, r16
	adc XH, r17
	std Y+SND_NOISE+SND_PHASE, XL
	std Y+SND_NOISE+SND_PHASE+1, XH
	ldd XL, Y+SND_LFSR
	ldd XH, Y+SND_LFSR+1
	brcc 2f
	mov r16, XL
	lsr r16
	eor r16, XL
	lsr XH
	ror XL
	sbrc r16, 0
	ori XH, 0x40
	ldd r17, Y+SND_NOISE+SND_DUTY
	tst r17
	breq 3f
	andi XL, 0xBF
	sbrc r16, 0
	ori XL, 0x40
3:
	std Y+SND_LFSR, XL
	std Y+SND_LFSR+1, XH
2:
	sbrc XL, 0
	rjmp 4f
	ldd r16, Y+SND_NOISE+SND_VOL
	add r18, r16
4:
.endm

.global tvtext_driver_init
tvtext_driver_init:
	push r20
	ldi r20, lo8(pm(long_vsync_sync))
	sts timer1_compa_handler+0, r20
	ldi r20, hi8(pm(long_vsync_sync))
	sts timer1_compa_handler+1, r20
	ldi r20, 5
	sts scan_region_repeat, r20
	pop r20
	ret

.global TIMER1_COMPA_vect
TIMER1_COMPA_vect:
	in r_sreg_save,_SFR_IO_ADDR(SREG) ; [1]
	push ZL                           ; [2]
	push ZH                           ; [2]
	push YL                           ; [2]
	push YH                           ; [2]

	; Disable CTC.
	ldi ZL, _BV(CS10)
	sts _SFR_MEM_ADDR(TCCR1B),ZL

	lds ZL,_SFR_MEM_ADDR(TCNT1L) ; [2]
	sbrs ZL,0                    ; [2/1] \_ bit 0 = 0: 3cc \  00 -> 7
	rjmp .                       ; [2]   /  bit 0 = 1: 2cc  | 01 -> 6
	sbrs ZL,1                    ; [2/1] \_ bit 1 = 0: 4cc  | 10 -> 5
	lpm ZL,Z                     ; [3]   /  bit 1 = 1: 2cc /  11 -> 4

	lds ZL, timer1_compa_handler+0      ; [2]
	lds ZH, timer1_compa_handler+1      ; [2]
	ijmp                                ; [2]

; Exits the interrupt handler and sets the screen colour back to black.
exit_timer1_compa_vect:
	sts timer1_compa_handler+0, ZL
	sts timer1_compa_handler+1, ZH
	sts _SFR_MEM_ADDR(OCR1AH), YH
	sts _SFR_MEM_ADDR(OCR1AL), YL
exit_timer1_compa_vect_no_store:
	; Re-enable CTC.
	ldi ZL, _BV(WGM12) | _BV(CS10)
	sts _SFR_MEM_ADDR(TCCR1B),ZL

	; Clear interrupts (if any happened).
	sbi _SFR_IO_ADDR(TIFR1), OCF1A

	pop YH
	pop YL
	pop ZH
	pop ZL
	out _SFR_IO_ADDR(SREG),r_sreg_save ; [1]
	reti

; Sound: exits as exit_timer1_compa_vect at the end of a field, after running the sound sequencer with interrupts
; enabled: the next video interrupts nest into it (it runs like the main program, whose state it saves). Skipped if
; the last frame's is still running. Interrupts stay enabled up to the RETI (a late video interrupt would move a
; sync edge): the interrupted program's SREG goes back with the I flag set, before Y and Z.
exit_timer1_compa_vect_sound:
	sts timer1_compa_handler+0, ZL
	sts timer1_compa_handler+1, ZH
	sts _SFR_MEM_ADDR(OCR1AH), YH
	sts _SFR_MEM_ADDR(OCR1AL), YL
	ldi ZL, _BV(WGM12) | _BV(CS10)
	sts _SFR_MEM_ADDR(TCCR1B),ZL
	sbi _SFR_IO_ADDR(TIFR1), OCF1A
	lds ZL, snd_busy
	tst ZL
	brne 1f
	; The nested video interrupts overwrite r_sreg_save: keep the interrupted program's SREG on the stack.
	push r_sreg_save
	push r0
	push r1
	push r18
	push r19
	push r20
	push r21
	push r22
	push r23
	push r24
	push r25
	push r26
	push r27
	ldi ZL, 1
	sts snd_busy, ZL
	clr r1
	sei
	call sound_frame
	sts snd_busy, r1
	pop r27
	pop r26
	pop r25
	pop r24
	pop r23
	pop r22
	pop r21
	pop r20
	pop r19
	pop r18
	pop r1
	pop r0
	pop ZL
	ori ZL, _BV(SREG_I)
	pop YH
	pop YL
	out _SFR_IO_ADDR(SREG), ZL
	pop ZH
	pop ZL
	reti
1:
	pop YH
	pop YL
	pop ZH
	pop ZL
	out _SFR_IO_ADDR(SREG),r_sreg_save
	reti

; PAL: broad pulse, 27.3 us of sync.
long_vsync_sync:
	cbi _SFR_IO_ADDR(TVTEXT_SYNC_PORT),TVTEXT_SYNC_BIT
	SOUND_VSYNC_OUT
	ldi YL,lo8(c_broad_sync-1)
	ldi YH,hi8(c_broad_sync-1)
	ldi ZL,lo8(pm(long_vsync_black))
	ldi ZH,hi8(pm(long_vsync_black))
	jmp exit_timer1_compa_vect

; PAL: then 4.7 us of black.
long_vsync_black:
	sbi _SFR_IO_ADDR(TVTEXT_SYNC_PORT),TVTEXT_SYNC_BIT
	; Is this the last long vsync?
	lds YL, scan_region_repeat
	dec YL
	brne long_vsync_not_finished
	; Long sync is always followed by 5x short sync.
	ser YL
	sts scan_region_repeat+1, YL ; Used to denote that we're entering short sync from long sync.
	ldi YL, 5
	ldi ZL,lo8(pm(short_vsync))
	ldi ZH,hi8(pm(short_vsync))
	jmp long_vsync_finished
long_vsync_not_finished:
	ldi ZL,lo8(pm(long_vsync_sync))
	ldi ZH,hi8(pm(long_vsync_sync))
long_vsync_finished:
	sts scan_region_repeat, YL
	ldi YL,lo8(c_broad_black-1)
	ldi YH,hi8(c_broad_black-1)
	jmp exit_timer1_compa_vect

; PAL: an equalizing pulse, 2.35 us of sync timed in the handler, then black to the next half line. 5 before the
; broad pulses, 5 after them; the half line after the last one has no pulse (as line 318 of PAL's second field), so
; the active lines start on the line grid: 312 lines a field.
short_vsync:
	cbi _SFR_IO_ADDR(TVTEXT_SYNC_PORT),TVTEXT_SYNC_BIT     ; [2]
	cbi _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),TVTEXT_PICTURE_BIT ; [2]
	ldi YL, 15                                             ; [1]
2:	dec YL                                                 ; [3 x 15 - 1]
	brne 2b
	nop                                                    ; [1]
	sbi _SFR_IO_ADDR(TVTEXT_SYNC_PORT), TVTEXT_SYNC_BIT    ; 50 cycles after the CBI (2.35 us as the TV slices it).
	SOUND_VSYNC_OUT
	; Is this the last short vsync?
	lds YL,scan_region_repeat
	dec YL
	brne short_vsync_not_finished
	; Short sync is either followed by 5x long sync or active display.
	lds YL,scan_region_repeat+1
	inc YL
	breq short_vsync_enter_active_display
short_vsync_enter_long_sync:
	; We've just finished a frame!
	lds ZL,tvtext_frame_counter+0
	lds ZH,tvtext_frame_counter+1
	adiw ZL,1
	sts tvtext_frame_counter+0,ZL
	sts tvtext_frame_counter+1,ZH
		
	ldi YL, 5
	ldi ZL,lo8(pm(long_vsync_sync))
	ldi ZH,hi8(pm(long_vsync_sync))
	; Sound: the sequencer runs once a frame, here.
	sts scan_region_repeat, YL
	ldi YL,lo8(c_half_line-1)
	ldi YH,hi8(c_half_line-1)
	jmp exit_timer1_compa_vect_sound
short_vsync_enter_active_display:
	; We're about to enter active display.
	call set_up_cursor
	; Initialise the scanline counter, skipping the first few lines.
	ldi YL,lo8(-(32+1))
	ldi YH,hi8(-(32+1))
	lds ZL,tvtext_offset_y+0
	lds ZH,tvtext_offset_y+1
	sub YL,ZL
	sbc YH,ZH
	; If the screen is blanked, hide the display by using a scanline counter offset that would result in the display never being shown.
	lds ZL,tvtext_flags
	sbrs ZL,TVTEXT_VISIBLE
	ldi YH,0x80
	sts scanline_counter+0, YL
	sts scanline_counter+1, YH
	; 304 lines in PAL.
	ldi YH,hi8(-304)
	sts scan_region_repeat+1, YH
	ldi YL,lo8(-304)
	ldi ZL,lo8(pm(active_sync))
	ldi ZH,hi8(pm(active_sync))
	; PAL: no pulse on the next half line; the first active line starts a line from now.
	sts scan_region_repeat, YL
	ldi YL,lo8(c_line-1)
	ldi YH,hi8(c_line-1)
	jmp exit_timer1_compa_vect
short_vsync_not_finished:
	ldi ZL,lo8(pm(short_vsync))
	ldi ZH,hi8(pm(short_vsync))
short_vsync_finished:
	sts scan_region_repeat, YL
	ldi YL,lo8(c_half_line-1)
	ldi YH,hi8(c_half_line-1)
	jmp exit_timer1_compa_vect

set_up_cursor:
	; Calculate the cursor offset and character.
	push r0
	push r1
	lds r0,tvtext_cursor_row
	ldi YL,TVTEXT_BUFFER_WIDTH
	mul r0,YL
	lds YL,tvtext_cursor_column
	clr YH
	add r0,YL
	adc r1,YH
	ldi YL,lo8(tvtext_buffer)
	ldi YH,hi8(tvtext_buffer)
	add r0,YL
	adc r1,YH
	sts cursor_cell+0,r0
	sts cursor_cell+1,r1
	movw YL,r0
	ld YL,Y
	lds YH,tvtext_flags
	; Is the cursor visible?
	sbrs YH,TVTEXT_CURSOR_ENABLED
	rjmp found_cursor_char
	sbrs YH,TVTEXT_CURSOR_VISIBLE
	rjmp found_cursor_char
	lds YL,tvtext_cursor
found_cursor_char:
	sts cursor_char,YL
	; Do we need to blink the cursor?
	lds YL,tvtext_cursor_flash_timer
	dec YL
	brne no_flash_cursor
	; Blink the cursor.
	ldi YL,_BV(TVTEXT_CURSOR_VISIBLE)
	eor YH,YL
	sts tvtext_flags,YH
	lds YL,tvtext_cursor_flash_period
no_flash_cursor:
	sts tvtext_cursor_flash_timer,YL
	pop r1
	pop r0
	ret

; 4uS of sync.
active_sync:
	cbi _SFR_IO_ADDR(TVTEXT_SYNC_PORT),TVTEXT_SYNC_BIT
	cbi _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),TVTEXT_PICTURE_BIT

	; Increment the scanline counter. [10]
	lds YL,scanline_counter+0 ; [2]
	lds YH,scanline_counter+1 ; [2]
	adiw YL,1                 ; [1]
	sts scanline_counter+0,YL ; [2]
	sts scanline_counter+1,YH ; [2]

	ldi YL,lo8(c_active_sync-1)
	ldi YH,hi8(c_active_sync-1)
	ldi ZL,lo8(pm(active_back_porch))
	ldi ZH,hi8(pm(active_back_porch))
	jmp exit_timer1_compa_vect

; 8uS of back porch.
active_back_porch:
	sbi _SFR_IO_ADDR(TVTEXT_SYNC_PORT),TVTEXT_SYNC_BIT ; [1]

	; Have we finished scanning the active display? [25]
	lds YL,scan_region_repeat+0             ; [2]
	lds YH,scan_region_repeat+1             ; [2]
	adiw YL,1                               ; [2]
	sts scan_region_repeat+0,YL             ; [2]
	sts scan_region_repeat+1,YH             ; [2]
	brne active_display_not_finished        ; [2/1]

active_display_finished:
	ldi ZL,lo8(pm(short_vsync))             ; [1] \.
	ldi ZH,hi8(pm(short_vsync))             ; [1]  |
	ldi YL,5                                ; [1]  |_ [7] PAL: 5 equalizing pulses.
	sts scan_region_repeat,YL               ; [2]  |
	jmp active_display_exit                 ; [2] /'
active_display_not_finished_delay:
	rjmp .                                  ; [2] \.
	rjmp .                                  ; [2]  |_ [6]
	rjmp .                                  ; [2] /'
active_display_not_finished:
	ldi ZL,lo8(pm(active_sync))             ; [1] \_ [2]
	ldi ZH,hi8(pm(active_sync))             ; [1] /

	rjmp .                                  ; [2] \.
	rjmp .                                  ; [2]  |_ [5]
	nop                                     ; [1] /'

active_display_exit:
	ldi YL,lo8(c_active_picture-1)          ; [1] \_ [2]
	ldi YH,hi8(c_active_picture-1)          ; [1] /

	sts timer1_compa_handler+0,ZL           ; [2] \.
	sts timer1_compa_handler+1,ZH           ; [2]  |_ [8]
	sts _SFR_MEM_ADDR(OCR1AH),YH            ; [2]  |
	sts _SFR_MEM_ADDR(OCR1AL),YL            ; [2] /'

	push r0
	push r1
	push r_font_data_l
	push r_font_data_h
	push r_characters_left
	push r_font_row
	push r_font_invert_mask
	push XL
	push XH

active_display:

	; Sound: on even lines, send the next sample to the DAC (PB1-PB5): 7812.5 samples a second; on odd lines, the
	; midpoint between it and the next one (linear interpolation: the DAC moves 15625 times a second, half steps
	; instead of the 7.8 kHz stairs), rounded half to even: rounding it always down shifted every odd line by a quarter
	; level on average, a 7.8 kHz tone 26 dB under the music. 27 cycles on every path. PAL: the line sync is 15
	; cycles longer than the driver's, so this interrupt comes 15 cycles later; the offset delay below is 14 loops
	; (42 cycles) shorter, so the picture starts where it did after the sync's leading edge (offsets below 15 act as
	; 15, the default).
	lds YL, scanline_counter+0        ; [2]
	sbrc YL, 0                        ; [2/1]
	rjmp 5f                           ; [2] Odd line.
	lds ZL, snd_regs+SND_READ         ; [2]
	lds YL, snd_regs+SND_WRITE        ; [2]
	cp ZL, YL                         ; [1]
	breq 6f                           ; [1/2] Ring empty: keep the last sample.
	ldi ZH, hi8(SND_RING)             ; [1]
	ld YL, Z+                         ; [2]
	sts snd_regs+SND_READ, ZL         ; [2]
	in YH, _SFR_IO_ADDR(PORTB)        ; [1]
	andi YH, (~SND_DAC_MASK) & 0xFF   ; [1]
	or YH, YL                         ; [1]
	out _SFR_IO_ADDR(PORTB), YH       ; [1]
	nop                               ; [1]
	nop                               ; [1]
	nop                               ; [1]
	nop                               ; [1]
	nop                               ; [1]
	nop                               ; [1]
	rjmp 3f                           ; [2] 27
6:	rjmp .                            ; [2] 11
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp 3f                           ; [2] 27
7:	rjmp .                            ; [2] 12
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	rjmp .                            ; [2]
	nop                               ; [1]
	rjmp 3f                           ; [2] 27
5:	lds ZL, snd_regs+SND_READ         ; [2] 5
	lds YL, snd_regs+SND_WRITE        ; [2]
	cp ZL, YL                         ; [1]
	breq 7b                           ; [1/2] Ring empty: keep the last sample.
	ldi ZH, hi8(SND_RING)             ; [1]
	ld YL, Z                          ; [2] The next sample (taken on the next line).
	in YH, _SFR_IO_ADDR(PORTB)        ; [1]
	mov ZL, YH                        ; [1]
	andi ZL, SND_DAC_MASK             ; [1] The sample out now.
	add YL, ZL                        ; [1] Twice the midpoint (levels in bits 1-6).
	sbrc YL, 2                        ; [2/1] Half to even: +1 level when the halved sum is odd.
	subi YL, -2                       ; [1]
	lsr YL                            ; [1]
	andi YL, SND_DAC_MASK             ; [1]
	andi YH, (~SND_DAC_MASK) & 0xFF   ; [1]
	or YH, YL                         ; [1]
	out _SFR_IO_ADDR(PORTB), YH       ; [1]
	nop                               ; [1]
	nop                               ; [1] 27
3:

	; Delay by the screen offset value.
	lds r_characters_left,tvtext_offset_x ; [2]
	subi r_characters_left, 15            ; [1]
	brcc 4f                               ; [1/2]
	clr r_characters_left                 ; [1]
4:	inc r_characters_left                 ; [1]
1:	dec r_characters_left
	brne 1b

	; Is the screen inverted?
	lds r_font_row,tvtext_flags                              ; [1]
	clr r_font_invert_mask                                   ; [1]
	sbrc r_font_row,TVTEXT_INVERTED                          ; [2/1]
	ser r_font_invert_mask                                   ; [1]
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_invert_mask ; [1]

	; Are we on the screen?
	lds r_characters_left,scanline_counter+1
	or r_characters_left,r_characters_left
	breq 1f
	jmp active_display_render
1:

	.if TVTEXT_SKIP_ALTERNATE_ROWS
		lds r_characters_left,scanline_counter+0 ; [2]
		sbrc r_characters_left,0                 ; [2/1]
		jmp active_display_render                ; [2]
	.endif

	; Handle the cursor.
	lds YL,cursor_cell+0 ; [2]
	lds YH,cursor_cell+1 ; [2]
	ld r0,Y              ; [1]
	push r0              ; [2]
	lds r0,cursor_char   ; [2]
	st Y,r0              ; [2]

	; Get font data offset.
	ldi r_font_data_l,lo8(tvtext_font_data)
	ldi r_font_data_h,hi8(tvtext_font_data)

	; Offset the font data by the scanline number.
	lds XL,scanline_counter+0
	lsr XL
	andi XL,7
	clr XH
	add r_font_data_l,XL
	adc r_font_data_h,XH

	; Calculate the position in the text buffer:
	lds XL,scanline_counter+0  ; [2]
	swap XL                    ; [1]
	andi XL,15                 ; [1]
	ldi XH,TVTEXT_BUFFER_WIDTH ; [1]
	mul XH,XL                  ; [2]
	
	ldi XL,lo8(tvtext_buffer) ; [1]
	ldi XH,hi8(tvtext_buffer) ; [1]
	add XL,r0                 ; [1]
	adc XH,r1                 ; [1]
	; Fetch first character.

	ldi ZL, 8             ; [1]
	ld r0, X+             ; [2]
	mul r0, ZL            ; [2] Multiply character index by 8.
	add r0, r_font_data_l ; [1] \_ Offset font data row by scanline number.
	adc r1, r_font_data_h ; [1] /
	movw ZL, r0           ; [1]

	; Display first five columns of first character and fetch second one.
	
	; (1)
	lpm r_font_row,Z                                 ; [3]
	eor r_font_row,r_font_invert_mask                ; [1]
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	nop                                              ; [1]
	rol r_font_row                                   ; [1]

	; (2)
	rjmp .                                           ; [2] <- [2] before.
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	ldi ZL,8                                         ; [1] \_ [2] after.
	rol r_font_row                                   ; [1] /

	; (3)
	ld r0,X+                                         ; [2] <- [2] before.
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	mul r0,ZL                                        ; [2] <- [2] after. (Multiply character index by 8).

	; (4)
	rol r_font_row                                   ; [1] \_ [2] before.
	add r0,r_font_data_l                             ; [1] /
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	nop                                              ; [1] \_ [2] after.
	adc r1,r_font_data_h                             ; [1] /  Offset font data row by scanline number.

	; (5)
	movw ZL,r0                                       ; [1] \_ [2] before.
	rol r_font_row                                   ; [1] /
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	ldi r_characters_left,TVTEXT_BUFFER_WIDTH-1      ; [1] \_ [2] after.
	nop                                              ; [1] /

output_scanline_loop:                                ; Clock out the rest of the scanline.

	; (6)
	nop                                              ; [1] \_ [2] before.
	rol r_font_row                                   ; [1] /
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	
	.ifeq TVTEXT_CHARACTER_WIDTH-8
		
		; Shift out an extra two pixels.
		rjmp .                                           ; [2] <- [2] after.
		
		; (7)
		nop                                              ; [1] \_ [2] before.
		rol r_font_row                                   ; [1] /
		out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
		.if TVTEXT_SQUASHED_HORIZONTALLY
			nop                                              ; [1] <- [1] after.
		.else
			rjmp .                                           ; [2] <- [2] after.
		.endif
	
		; (8)
		nop                                              ; [1] \_ [2] before.
		rol r_font_row                                   ; [1] / 
		out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]

	.endif
	lpm r_font_row,Z                                 ; [3] <- One of these clock cycles is used below.

	; (1)
	/* One clock cycle left over from LPM */         ; [1] \_ [2] before.
	eor r_font_row,r_font_invert_mask                ; [1]
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	ldi ZL,8                                         ; [1] \_ [2] after.
	rol r_font_row                                   ; [1] /

	; (2)
	ld r0,X+                                         ; [2] <- [2] before.
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	mul r0,ZL                                        ; [2] <- [2] after. (Multiply character index by 8).

	; (3)
	rol r_font_row                                   ; [1] \_ [2] before.
	nop                                              ; [1] /
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	add r0,r_font_data_l                             ; [1] \_ [2] after.
	adc r1,r_font_data_h                             ; [1] /  Offset font data row by scanline number.

	; (4)
	movw ZL,r0                                       ; [1] \_ [2] before.
	rol r_font_row                                   ; [1] /
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	.if TVTEXT_SQUASHED_HORIZONTALLY
		nop                                              ; [2] <- [2] after.
	.else
		rjmp .                                           ; [1] <- [1] after.
	.endif

	; (5)
	rol r_font_row                                   ; [1] \_ [2] before.
	dec r_characters_left                            ; [1] /
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
	brne output_scanline_loop                        ; [2/1] \_ [2] after.
	nop                                              ; [1]   /

	; Output final pixel(s).
	; (6)
	nop                                              ; [1]
	rol r_font_row                                   ; [1]
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]

	.ifeq TVTEXT_CHARACTER_WIDTH-8
		
		; Shift out an extra two pixels.
		rjmp .                                           ; [2] <- [2] after.
		
		; (7)
		nop                                              ; [1] \_ [2] before.
		rol r_font_row                                   ; [1] /
		out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]
		.if TVTEXT_SQUASHED_HORIZONTALLY
			nop                                              ; [1] <- [1] after.
		.else
			rjmp .                                           ; [2] <- [2] after.
		.endif

		; (8)
		nop                                              ; [1] \_ [2] before.
		rol r_font_row                                   ; [1] / 
		out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_row ; [1]

	.endif

	pop r0                                           ; [2] (Restore character under cursor part 1).

	; Blank rest of scanline.
	st Y,r0                                                  ; [2] (Restore character under cursor part 2).
	out _SFR_IO_ADDR(TVTEXT_PICTURE_PORT),r_font_invert_mask ; [1]

active_display_skip_scanline:

	pop XH
	pop XL
	pop r_font_invert_mask
	pop r_font_row
	pop r_characters_left
	pop r_font_data_h
	pop r_font_data_l
	pop r1
	pop r0

	jmp exit_timer1_compa_vect_no_store

; Sound: a line without picture renders up to 4 samples into the ring (about 130 cycles each; the line has about
; 1000 to spare). The drawn lines (256: 16 rows of 16 lines, one block) live on what the ring holds (128 samples).
active_display_render:
	ldi YL, lo8(snd_regs)
	ldi YH, hi8(snd_regs)
	ldi r19, 4
render_sample:
	ldd ZL, Y+SND_WRITE
	ldd r16, Y+SND_READ
	mov r17, ZL
	inc r17
	cp r17, r16
	breq active_display_skip_scanline ; The ring is full.
	clr r18
	SOUND_PULSE SND_PULSE1
	SOUND_PULSE SND_PULSE2
	SOUND_WAVE
	SOUND_NOISE
	; Gain 1.5 (the music peaks near 36 of the 60 the voices can reach), clipped to the DAC's 62.
	mov r16, r18
	lsr r16
	add r18, r16
	cpi r18, 63
	brlo 1f
	ldi r18, 62
1:	andi r18, SND_DAC_MASK
	ldd ZL, Y+SND_WRITE
	ldi ZH, hi8(SND_RING)
	st Z+, r18
	std Y+SND_WRITE, ZL
	dec r19
	breq 1f
	rjmp render_sample
1:	rjmp active_display_skip_scanline
