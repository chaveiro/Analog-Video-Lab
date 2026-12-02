; =====================================================================================================================
; CV11f – CV11 decoder (descrambler), reconstructed from the flash image CV11f.hex
; =====================================================================================================================
;
; There is no original source: this file is a disassembly of CV11f.hex with names and comments added. Assembled
; with avra it gives back CV11f.hex word for word (tools/build.py checks it); every instruction, including the dead
; ones, is kept as it is in the image. Names and comments are an interpretation. Times in µs are relative to 0H
; (the leading edge of a sync pulse) with the board locked to its input; they come from running the image in the
; lab emulator (the mux switches when the OUT completes), not from hardware.
;
; Board: CV11, AT90S1200 at 10 MHz (fixed crystal). PB0 / PB1: sync comparator (ACSR bit 5 ACO high above the
; sync slice level, low in sync). PD2-PD4: 4051 select, PD6: clamp switches. PB2 SOMI (inverted audio), PB3 SOMN
; (normal audio), PB4 VOL (lower audio gain), PB6 SCART switching.
;
; PORTD values written as a whole (bits 2-4 select the 4051 input, PD6 = clamp):
;   0x00  X0  video          the input as received
;   0x04  X1  invertedVideo  the input inverted (black <-> white)
;   0x10  X4  black          black level
;   0x14  X5  sync           sync level
;
; ---------------------------------------------------------------------------------------------------------------------
; How it works
; ---------------------------------------------------------------------------------------------------------------------
;
; Timer0 counts the CPU clock. Its overflow interrupt runs once per half line (32 µs = 320 cycles): the handler
; waits inside for the next overflow (256 cycles), then adds a reload (r21, 0xC3 nominal) to TCNT0 so that the
; following overflow comes 64 cycles later. The main loop waits for TCNT0 >= 0xF9 and idles in NOPs, so the
; interrupt always enters from a one-cycle instruction (fixed latency). The main loop also flips r19 bit 0 before
; every interrupt: bit 0 = 0 in the interrupt before 0H of a line ("line start"), 1 before mid-line.
;
; Each interrupt writes a sequence of mux codes held in r0..r9 at fixed times around the next 0H:
;
;   r0 (= r1 at line start, r2 at mid-line)  -4.4 µs   end of the previous half line
;   r3                                       -0.8 µs
;   r4                                       -0.2 µs
;   (six comparator samples r10..r15: -0.1 .. +0.4 µs, the sync edge for the phase lock)
;   r5                                       +2.8 µs
;   r6, r7                                   +5.2, +6.0 µs   (line states 8..15 only)
;   clamp pulse PD6                          +6.9 .. +9.3 µs (states 8..15, if the comparator is high)
;   r8, r9                                   +9.7, +10.1 µs  (states 8..15 only)
;
; Uncoded (r19 bit 4 = 0, after reset): every code is 0x00, the input passes through (a clamp pulse on the back
; porch), VOL and SOMI are on (the audio passes inverted, at the low gain). The interrupt measures the sync edge on every line start (r21 = 0xC0 +
; number of low samples among r10..r14, so the lock puts the edge between the 2nd and 3rd sample) and moves the
; half-line parity when there is no sync at line start. It also looks for the vertical sync: r16 (the comparator
; sampled at about +20 µs) is low only inside broad pulses; r20 counts consecutive half lines with r16 low, and
; when it reaches 5 the half-line counter r24:r23 (1..625, one field) is set to 5.
;
; The coded signal carries a second group of 5 broad pulses 32 half lines after the field sync, on lines 17-19
; (field 1, half lines 32-36 from line 1) and 330-332 (field 2). When r20 reaches 5 with r23 = 0x25 (37), i.e.
; 32 half lines after the field sync was found, the decoder switches to coded mode: VOL and SOMI off, and the line
; sequencer (r26 state, r25 half lines left in it) starts in state 9. In coded mode the field is rebuilt:
;
;   state  half lines  output (r0..r9)                                       lines (field 1 / field 2)
;   9      20          black, regenerated H sync (-0.2 .. +5.2 µs)            14-23     / 327-336
;                      (the second broad group lies here and is blanked)
;   0x0A   1           as below, first half line                             24        / 337
;   0x0B-D 256+256+59  picture: video from -0.2 to +9.7 µs (sync and burst    24-309    / 337-622
;                      as received), black to +10.1 µs, then the input
;                      INVERTED back to -0.8 µs, black to -0.2 µs
;   0x0F   2 or 1      black (end of field)                                  309.5-310 / 622.5
;   0      5           pre-equalizing pulses (sync -0.2 .. +2.8 µs)          623.5-625 / 311-313
;   1      5           broad pulses (sync -0.2 .. +27.6 µs)                  1-3       / 313.5-315.5
;   7      5           post-equalizing pulses                                 3.5-5.5   / 316-318
;   8      17 or 16    VBI lines passed through as received                  6-13.5    / 318.5-326.5
;
; r19 bit 1 flips every field and picks 2 / 17 or 1 / 16 half lines for states 0x0F / 8: one field is a half
; line longer, which gives the 312.5-line interlace. The picture is decoded by inverting it again: the coded
; signal has its active video inverted on the decoded picture lines, sync and burst normal.
;
; Lock check, once per field (state 0x0A): r17 counts low comparator samples in the 5 half lines of the field
; sync (state 1 and the first of state 7), r18 in 5 half lines of state 9 (where the second broad group is).
; 5 means the coded signal is there and clears the matching nibble of r28; otherwise that nibble counts up, and
; after 8 fields in a row without the field sync (low nibble) or without the second broad group (high nibble)
; the decoder returns to the uncoded state (pass through).
;
; Audio: every interrupt closes SOMI (line start) or SOMN (mid-line) for a short pulse (coded mode only): the
; audio is sampled 31250 times a second with its sign flipped on every sample (spectral inversion around the
; line frequency, 15.625 kHz); the same switching scrambles and descrambles.
;
; SCART: in coded mode PB6 toggles every field for the first 21 fields, then stays on.
;
; ---------------------------------------------------------------------------------------------------------------------

.device AT90S1200

; I/O registers (AT90S1200)
.equ ACSR   = 0x08          ; analog comparator; bit 5 ACO
.equ PIND   = 0x10
.equ DDRD   = 0x11
.equ PORTD  = 0x12
.equ DDRB   = 0x17
.equ PORTB  = 0x18
.equ WDTCR  = 0x21
.equ TCNT0  = 0x32
.equ TCCR0  = 0x33
.equ TIFR   = 0x38          ; bit 1 TOV0
.equ TIMSK  = 0x39          ; bit 1 TOIE0
.equ GIMSK  = 0x3B

; Mux codes (PORTD)
.equ VIDEO    = 0x00
.equ INVERTED = 0x04
.equ BLACK    = 0x10
.equ SYNC     = 0x14

; PORTB bits
.equ SOMI = 2               ; inverted audio path
.equ SOMN = 3               ; normal audio path
.equ VOL  = 4               ; lower audio gain (IC1C puts R38 across R33)
.equ SCART = 6              ; SCART switching

; Registers
;   r0        code of the interrupt's first write (copy of r1 or r2)
;   r1        code from -4.4 µs before a line start (end of the second half line)
;   r2        code from -4.4 µs before mid-line (end of the first half line)
;   r3..r9    codes written around 0H (see above)
;   r10..r15  comparator samples (ACSR) around 0H: r10..r14 phase, r15 "still in sync" at +0.4 µs
;   r16       comparator sampled at about +20 µs (low = broad pulse)
;   r17       field sync lock count, r18 second broad group lock count
;   r19       flags: bit 0 half-line parity (0 = line start), bit 1 field parity, bit 2 measure the phase on this
;             line (coded mode), bit 4 coded mode
;   r20       consecutive half lines with r16 low
;   r21       Timer0 reload (0xC3 nominal, 0xC0 + low samples when measured)
;   r23, r24  half-line counter, low / high byte (1..625)
;   r25       half lines left in the current line state
;   r26       line state
;   r27       SCART field counter
;   r28       lock loss counters: low nibble field sync, high nibble second broad group
;   r29       PORTB image
;   r31       scratch, delay counter

.cseg
.org 0
        rjmp    reset                   ; reset
        rjmp    reset                   ; INT0 (not enabled)
        rjmp    half_line               ; Timer0 overflow: every half line
        rjmp    reset                   ; analog comparator (not enabled)

; =====================================================================================================================
; Timer0 overflow: one half line
; =====================================================================================================================
half_line:
        mov     r0, r1                  ; first write: r1 before a line start, r2 before mid-line (-4.4 µs)
        sbrc    r19, 0
        mov     r0, r2
        out     PORTD, r0
        ldi     r31, 1 << SOMI          ; audio sample: SOMI (inverted copy) at line start, SOMN (normal) at mid-line
        sbrc    r19, 0
        ldi     r31, 1 << SOMN
        or      r29, r31
        sbrs    r19, 0
        rjmp    line_start
        ; --- mid-line -----------------------------------------------------------------------------------------------
        sbrs    r19, 4
        rjmp    mid_uncoded             ; uncoded: nothing to write at mid-line
        sbrs    r26, 3
        rjmp    sync_pulses             ; coded, states 0..7 (field sync): pulses at mid-line too
        rcall   ret_only                ; coded, states 8..15: nothing at mid-line, audio sample only
        rjmp    audio_pulse

line_start:
        rjmp    ls_1                    ; 2-cycle delays: the line start path reaches sync_pulses with the same
ls_1:   rjmp    sync_pulses             ; timing as the mid-line one
sync_pulses:
        rjmp    sp_1
sp_1:   ldi     r31, 5
        rcall   delay
        out     PORTD, r3               ; -0.8 µs
        nop
        rjmp    sp_2
sp_2:   rjmp    sp_3
sp_3:   out     PORTD, r4               ; -0.2 µs
        nop
        in      r10, ACSR               ; comparator samples, one per cycle, -0.1 .. +0.4 µs from 0H
        in      r11, ACSR               ; (the lock puts the sync edge between r11 and r12)
        in      r12, ACSR
        in      r13, ACSR
        in      r14, ACSR
        in      r15, ACSR
        sbrc    r19, 4
        out     PORTB, r29              ; coded: close the audio switch (sample starts)
        rjmp    sp_4
sp_4:   ldi     r31, 4
        rcall   delay
        out     PORTD, r5               ; +2.8 µs
        sbrs    r26, 3
        rjmp    pulses_done             ; states 0..7: done
        ldi     r31, 4
        rcall   delay
        rjmp    sp_5
sp_5:   out     PORTD, r6               ; +5.2 µs
        rcall   ret_only
        out     PORTD, r7               ; +6.0 µs
        rcall   ret_only
        in      r31, ACSR               ; clamp on the back porch, if not inside a broad pulse
        sbrc    r31, 5
        sbi     PORTD, 6                ; +6.9 µs
        ldi     r31, 5
        rcall   delay
        cbi     PORTD, 6                ; +9.3 µs
        rjmp    sp_6
sp_6:   out     PORTD, r8               ; +9.7 µs
        rjmp    sp_7
sp_7:   nop
        out     PORTD, r9               ; +10.1 µs
pulses_done:
        sbrs    r19, 4
        rjmp    measure_phase           ; uncoded: measure the sync edge on every line start

; --- Audio sample pulse (coded mode) ----------------------------------------------------------------------------------
audio_pulse:
        out     PORTB, r29              ; SOMI or SOMN closed
        ldi     r31, 0xFF - (1 << SOMI) - (1 << SOMN)
        and     r29, r31
ap_wait:
        in      r31, TCNT0              ; wait for TCNT0 >= 0xCD ...
        cpi     r31, 0xCD
        brcs    ap_wait
        cpi     r31, 0xD1               ; ... then take up the loop's jitter: one extra cycle per count below 0xD1
        brcs    ap_1
ap_1:   cpi     r31, 0xD0
        brcs    ap_2
ap_2:   cpi     r31, 0xCF
        brcs    ap_3
ap_3:   cpi     r31, 0xCE
        brcs    ap_4
ap_4:   nop
        out     PORTB, r29              ; both switches open again: the sample is held
        ; Phase measurement in coded mode: on half lines that end with a sync edge (line start in states 8..15,
        ; mid-line in states 0..7), and only where r19 bit 2 allows it (VBI and picture lines).
        sbrs    r19, 0
        rjmp    ap_line_start
        sbrc    r26, 3
        rjmp    next_state
        rjmp    ap_check
ap_line_start:
        sbrs    r26, 3
        rjmp    next_state
ap_check:
        sbrs    r19, 2
        rjmp    next_state

; --- Phase lock: r21 = 0xC0 + low samples among r10..r14 --------------------------------------------------------------
measure_phase:
        ldi     r21, 0xC0
        sbrs    r14, 5
        inc     r21
        sbrs    r13, 5
        inc     r21
        sbrs    r12, 5
        inc     r21
        sbrs    r11, 5
        inc     r21
        sbrs    r10, 5
        inc     r21
        sbrs    r19, 4
        rjmp    uncoded_parity
        sbrc    r15, 5                  ; coded: no sync at +0.4 µs (no edge here): keep the nominal reload
        ldi     r21, 0xC3
        rjmp    next_state
uncoded_parity:
        sbrc    r15, 5                  ; uncoded: no sync at a line start: we are at mid-line, move the parity
        ori     r19, 0x01               ; (the main loop flips it back to 0 for the next interrupt)

; --- Uncoded: clamp and vertical sync search --------------------------------------------------------------------------
mid_uncoded:
        sbrs    r19, 0
        rjmp    vsync_count
        in      r31, ACSR               ; clamp while the comparator is low
        sbrs    r31, 5
        sbi     PORTD, 6
        rcall   ret_only
        cbi     PORTD, 6
vsync_count:
        inc     r20                     ; r20: consecutive half lines with r16 low (broad pulses)
        sbrc    r16, 5
        clr     r20
        cpi     r20, 5
        brne    to_wait
        cpi     r23, 0x25               ; 5 broad pulses, 32 half lines after the field sync: coded signal
        breq    enter_coded
        cpi     r23, 0x26               ; one half line later (the other field): no change
        breq    to_wait
        rjmp    field_sync_found        ; anything else: this is the field sync, restart the half-line count

enter_coded:
        ori     r19, 0x10               ; coded mode
        andi    r29, 0xFF - (1 << VOL)  ; VOL off: the audio goes through the switches
        andi    r29, 0xFF - (1 << SOMI)
        out     PORTB, r29
        ldi     r26, 9                  ; line state 9, 8 half lines left (12 of its 20 are past)
        ldi     r25, 8
        ldi     r31, BLACK
        mov     r1, r31
        mov     r3, r31
        rcall   set_r2_r6_r9            ; r2, r6, r9 = black
        ldi     r31, SYNC
        mov     r4, r31
        mov     r5, r31
        ldi     r31, VIDEO
        mov     r7, r31
        ori     r19, 0x02               ; field parity
to_wait:
        rjmp    wait_overflow
field_sync_found:
        clr     r24
        ldi     r23, 5
        rjmp    wait_overflow

; =====================================================================================================================
; Line sequencer (coded mode): r25 half lines left in state r26; the codes for the next half lines
; =====================================================================================================================
next_state:
        dec     r25
        brne    to_wait
        inc     r26
        andi    r26, 0x0F
        cpi     r26, 0x00
        breq    st_pre_equalizing
        cpi     r26, 0x01
        breq    st_field_sync
        cpi     r26, 0x02
        breq    st_post_equalizing
        cpi     r26, 0x08
        breq    st_vbi
        cpi     r26, 0x09
        breq    st_blanked
        cpi     r26, 0x0A
        breq    st_first_picture
        cpi     r26, 0x0B
        breq    st_picture
        cpi     r26, 0x0C
        breq    st_picture_2
        cpi     r26, 0x0D
        breq    st_picture_3
        rjmp    st_end_of_field         ; 0x0E

st_pre_equalizing:                      ; state 0: 5 half lines of short sync pulses (-0.2 .. +2.8 µs), black
        andi    r19, 0xFB
        ldi     r25, 5
        mov     r1, r2
        mov     r5, r2
        ldi     r31, SYNC
        mov     r4, r31
        rjmp    wait_overflow

st_field_sync:                          ; state 1: 5 broad pulses (sync from -0.2 µs to the next r0 at +27.6 µs)
        ldi     r25, 5
        ldi     r31, 0x02               ; next field
        eor     r19, r31
        inc     r27                     ; SCART: toggle every field for 21 fields, then keep it on
        cpi     r27, 0x16
        brne    scart_toggle
        dec     r27
        ori     r29, 1 << SCART
        rjmp    scart_out
scart_toggle:
        sbrs    r29, SCART
        rjmp    scart_on
        andi    r29, 0xFF - (1 << SCART)
        rjmp    scart_out
scart_on:
        ori     r29, 1 << SCART
scart_out:
        sbrs    r19, 4
        andi    r29, 0xFF - (1 << SCART)
        out     PORTB, r29
        mov     r5, r4                  ; r5 = sync: the pulse lasts to the next half line
        rjmp    wait_overflow

st_post_equalizing:                     ; state 2 -> 7: 5 half lines of short pulses again
        ldi     r25, 5
        ldi     r26, 7
        mov     r5, r1
        rjmp    wait_overflow

st_vbi:                                 ; state 8: VBI lines as received (16 or 17 half lines), measure the phase
        ori     r19, 0x04
        ldi     r25, 0x10
        sbrs    r19, 1
        ldi     r25, 0x11
        rcall   set_all_video
        rjmp    wait_overflow

st_blanked:                             ; state 9: 20 half lines black with H sync (-0.2 .. +5.2 µs)
        andi    r19, 0xFB
        ldi     r25, 0x14
        ldi     r31, BLACK
        rcall   set_r1_r3_r7_r2_r6_r9
        ldi     r31, SYNC
        rjmp    set_r4_r5

st_first_picture:                       ; state 0x0A: 1 half line; inverted picture from +10.1 µs
        andi    r19, 0xFB
        ldi     r25, 0x01
        ldi     r31, BLACK
        mov     r8, r31
        ldi     r31, INVERTED
        mov     r2, r31
        mov     r9, r31
        ldi     r31, VIDEO
        mov     r7, r31
        mov     r6, r31
set_r4_r5:
        mov     r4, r31
        mov     r5, r31
        rjmp    wait_overflow

st_picture:                             ; state 0x0B: 256 half lines of picture, measure the phase
        ori     r19, 0x04
        mov     r1, r2                  ; inverted to the end of the line
        ldi     r31, BLACK
        mov     r3, r31                 ; black from -0.8 µs
st_picture_2:                           ; state 0x0C: 256 more
        clr     r25
        rjmp    wait_overflow
st_picture_3:                           ; state 0x0D: 59 more
        ldi     r25, 0x3B
        rjmp    wait_overflow

st_end_of_field:                        ; state 0x0E -> 0x0F: black, 2 or 1 half lines (field parity)
        ldi     r25, 0x02
        ldi     r26, 0x0F
        sbrs    r19, 1
        ldi     r25, 0x01
        ldi     r31, BLACK
        rcall   set_r7_r2_r6_r9

; =====================================================================================================================
; End of every interrupt: wait for the next Timer0 overflow, count the half line, lock checks, reload
; =====================================================================================================================
wait_overflow:
        in      r31, TIFR
        sbrs    r31, 1
        rjmp    wait_overflow
        out     TIFR, r31               ; clear TOV0 (no second interrupt)
        inc     r23                     ; half-line counter 1..625
        brne    count_wrap
        inc     r24
count_wrap:
        cpi     r24, 0x02
        brne    lock_check
        cpi     r23, 0x72
        breq    count_restart
        rjmp    lock_check
count_restart:
        clr     r24
        ldi     r23, 0x01
lock_check:
        in      r16, ACSR               ; comparator at about +20 µs: low only in a broad pulse
        cpi     r26, 0x01               ; field sync: 4 half lines of state 1 ...
        brne    lc_post
        cpi     r25, 0x05
        brcs    lc_count_17
        rjmp    reload
lc_post:
        cpi     r26, 0x07               ; ... and the first of state 7
        brne    lc_blanked
        cpi     r25, 0x05
        brne    reload
lc_count_17:
        sbrs    r16, 5
        inc     r17
        rjmp    reload
lc_blanked:
        cpi     r26, 0x09               ; second broad group: state 9 with 13..9 half lines left
        brne    lc_evaluate
        cpi     r25, 0x09
        brcs    reload
        cpi     r25, 0x0E
        brcc    reload
        sbrs    r16, 5
        inc     r18
        rjmp    reload
lc_evaluate:
        cpi     r26, 0x0A               ; once per field: 5 of 5 low samples, or count a miss
        brne    reload
        cpi     r17, 0x05
        brne    lc_sync_missed
        andi    r28, 0xF0
        rjmp    lc_group
lc_sync_missed:
        inc     r28
        sbrs    r28, 3
        rjmp    lc_group
lc_lost:
        rcall   init_uncoded            ; 8 fields missed: back to pass through
        rjmp    lc_done
lc_group:
        cpi     r18, 0x05
        brne    lc_group_missed
        andi    r28, 0x0F
        rjmp    lc_done
lc_group_missed:
        ldi     r31, 0x10
        add     r28, r31
        sbrs    r28, 7
        rjmp    lc_done
        rjmp    lc_lost
lc_done:
        clr     r17
        clr     r18
reload:
        in      r31, TCNT0              ; next overflow 0x100 - r21 + 3 cycles from here (64 for 0xC3)
        add     r31, r21
        out     TCNT0, r31
        ldi     r21, 0xC3
        reti

; =====================================================================================================================
; Uncoded state (reset, lock lost): pass through, VOL and SOMI on, SCART off
; =====================================================================================================================
init_uncoded:
        ldi     r31, VIDEO
        out     PORTD, r31
        mov     r8, r31
        ldi     r21, 0xC3
        clr     r26
        ldi     r26, 0x08               ; state 8 (r26 bit 3: line start writes r3..r9, all video)
        clr     r27
        clr     r24
        clr     r23
        clr     r19
        clr     r28
        ldi     r29, (1 << VOL) | (1 << SOMI)
        out     PORTB, r29
set_all_video:                          ; every code r1..r9 except r8 = video (the entries below: r31 into fewer)
        ldi     r31, VIDEO
        mov     r4, r31
        mov     r5, r31
set_r1_r3_r7_r2_r6_r9:
        mov     r1, r31
        mov     r3, r31
set_r7_r2_r6_r9:
        mov     r7, r31
set_r2_r6_r9:
        mov     r2, r31
        mov     r6, r31
        mov     r9, r31
        ret

delay:                                  ; 3 * r31 + 4 cycles with the RCALL (r31 >= 1)
        dec     r31
        brne    delay
ret_only:
        ret

; =====================================================================================================================
; Reset
; =====================================================================================================================
reset:
        cli
        wdr
        ldi     r31, 0x08               ; watchdog on (shortest period)
        out     WDTCR, r31
        ldi     r31, 0x7F               ; PD0-PD6 outputs
        out     DDRD, r31
        ldi     r31, 0xFC               ; PB2-PB7 outputs (PB0 / PB1: comparator)
        out     DDRB, r31
        clr     r31
        out     PORTD, r31
        out     GIMSK, r31
        out     ACSR, r31
        ldi     r31, 0x01               ; Timer0 at the CPU clock
        out     TCCR0, r31
        ldi     r31, 0x02               ; Timer0 overflow interrupt
        out     TIMSK, r31
        rcall   init_uncoded
        sei
main:
        in      r31, TCNT0              ; idle until just before the overflow ...
        cpi     r31, 0xF9
        brcs    main
        nop                             ; ... so the interrupt enters from a NOP (fixed latency)
        nop
        nop
        nop
        nop
        nop
        wdr
        ldi     r31, 0x01               ; flip the half-line parity for the coming interrupt
        eor     r19, r31
        rjmp    main
