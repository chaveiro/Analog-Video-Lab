; =====================================================================================================================
; CV11 encoder – produces the coded signal the CV11 decoder (CV11f) expects, on the CV11 board
; =====================================================================================================================
;
; Written for the lab from the reconstructed decoder (CV11f.asm), not from an original encoder; checked in the lab
; emulator only (encoder -> decoder), not on hardware. Times in µs are relative to 0H (the leading edge of a sync
; pulse) with the board locked to its input, as measured in the emulator (the mux switches when the OUT completes).
;
; Board: CV11, AT90S1200 at 10 MHz. Input: a standard PAL signal (the source). PB0 / PB1: sync comparator
; (ACSR bit 5 high above the sync slice level, low in sync). PORTD: 4051 select on PD2-PD4 (0x00 video,
; 0x04 inverted video, 0x14 sync), PD6 clamp. PB2 SOMI / PB3 SOMN: audio switches, PB4 VOL on (PB6 SCART off).
;
; The coded signal: what CV11f needs, plus everything it ignores scrambled as well. Half lines h count from 0 at
; line 1 (h = 2 * (line - 1), + 1 for the second half); field 1 is h 0-624, field 2 h 625-1249.
;
; - Picture lines 24-310 (h 46-619) and 337-622 (h 672-1243): the active video is inverted, from +9.9 µs to
;   -0.5 µs before the next line; sync, burst and back porch stay as received. The decoder inverts its input
;   again from +10.1 µs to -0.8 µs and blanks the gaps around, so both edges fall inside the decoder's black gaps.
;   (It blanks line 310 after +5.2 µs: inverting it there only scrambles.)
; - A second group of 5 broad pulses (sync from 0H to -4.4 µs before the next half line) on lines 17, 18 and the
;   first half of 19 (h 32-36) and on lines 330, 331 and the first half of 332 (h 658-662). The decoder enters
;   coded mode when it finds the group 32 half lines after the field sync (field 1) and checks both groups every
;   field to stay in it.
; - The rest of the lines the decoder blanks and rebuilds with its own line sync (14-23 and 327-336, h 26-45 and
;   652-671, around the groups): inverted all through, so they carry no sync and sit at the white level.
; - Equalizing pulses (h 5-9, 620-624, 630-634, 1245-1249): removed, black instead. The decoder rebuilds them; it
;   only samples the broad pulses (at about +20 µs), which stay as received, as do the VBI lines (6-13,
;   318.5-326.5), which the decoder passes through.
; - Audio: SOMI closed for a sample on every line start, SOMN on every mid-line: the audio is multiplied by ±1
;   every half line (spectral inversion around 15.625 kHz). The decoder does the same switching, which restores it.
;
; A TV without the decoder sees an inverted picture, no equalizing pulses and a second field sync 16 lines after
; the first: it loses its vertical hold.
;
; Timing follows CV11f: the Timer0 overflow interrupt runs every half line (320 cycles: one overflow waited for
; inside the handler, then TCNT0 += r21, 0xC3 nominal); the main loop flips the half-line parity (r19 bit 0, 0 =
; line start) and idles in NOPs before every interrupt so that it enters with a fixed latency. On line starts the
; handler samples the comparator once per cycle around 0H and sets r21 = 0xC0 + low samples among 5, which locks
; the sync edge between the 2nd and the 3rd sample; no sync at a line start moves the parity. The field sync is
; found by counting half lines with the comparator low at about +20 µs (only inside broad pulses): the 5th one in
; a row gives the half-line number (it is the first half of line 3 in field 1, the second half of line 315 in
; field 2, so the interrupt that sees it runs at h 5 or h 630).
;
; Each interrupt writes four codes, prepared by the previous one:
;   A  -4.4 µs   end of the previous half line (ends a broad pulse, keeps the inversion on picture lines)
;   B  -0.5 µs   before the sync edge: video (black on equalizing half lines, inverted on blanked ones)
;   C  +0.5 µs   sync on the second-group half lines
;   D  +9.9 µs   inverted video on picture lines
; and a clamp pulse (PD6, +6.9 .. +9.3 µs) on line starts outside broad pulses, with fixed timing either way.
;
; Build: python3 firmware/cv11-encoder+decoder/tools/build.py (avra) -> cv11-encoder.hex
; ---------------------------------------------------------------------------------------------------------------------

.device AT90S1200

.equ ACSR   = 0x08
.equ DDRD   = 0x11
.equ PORTD  = 0x12
.equ DDRB   = 0x17
.equ PORTB  = 0x18
.equ WDTCR  = 0x21
.equ TCNT0  = 0x32
.equ TCCR0  = 0x33
.equ TIFR   = 0x38
.equ TIMSK  = 0x39
.equ GIMSK  = 0x3B

; Mux codes (PORTD)
.equ VIDEO    = 0x00
.equ INVERTED = 0x04
.equ BLACK    = 0x10
.equ SYNC     = 0x14

; PORTB
.equ SOMI = 2
.equ SOMN = 3
.equ VOL  = 4                   ; on: IC4A gain about 1.3 (the decoder's VOL off, 5.7, makes up for the sampling)

.equ HALF_LINES = 1250          ; one frame

; Registers
;   r2        always 0
;   r10..r15  comparator samples around 0H (r10..r14 phase, r15 still in sync)
;   r16       comparator at about +20 µs (low = broad pulse), counted by the next interrupt
;   r17       clamp pulse value
;   r19       flags: bit 0 half-line parity (0 = line start), bit 2 field found
;   r20       consecutive half lines with r16 low
;   r21       Timer0 reload
;   r23, r24  half line h (0..1249), low / high byte
;   r25..r28  codes A, B, C, D for the next interrupt
;   r29       PORTB for the next interrupt (SOMI or SOMN)
;   r30, r31  scratch, delay counter (r31)
.def zero  = r2
.def codeA = r25
.def codeB = r26
.def codeC = r27
.def codeD = r28

; Next region of the frame: r31:r30 -= its length; borrow = h lies in it (RJMP: the handlers are out of BRCS range).
.macro REGION                           ; REGION length, label
        subi    r30, low(@0)
        sbci    r31, high(@0)
        brcc    PC + 2
        rjmp    @1
.endmacro

.cseg
.org 0
        rjmp    reset                   ; reset
        rjmp    reset                   ; INT0 (not enabled)
        rjmp    half_line               ; Timer0 overflow: every half line
        rjmp    reset                   ; analog comparator (not enabled)

; =====================================================================================================================
; Timer0 overflow: one half line. Cycles counted from the first OUT.
; =====================================================================================================================
half_line:
        out     PORTD, codeA            ; 0     A: -4.4 µs
        ldi     r31, 10                 ; 1     37 cycles
        rcall   delay
        nop                             ; 38
        out     PORTD, codeB            ; 39    B: -0.5 µs
        nop
        nop
        nop
        nop
        in      r10, ACSR               ; 44    comparator, one sample per cycle around 0H
        in      r11, ACSR
        in      r12, ACSR
        in      r13, ACSR
        in      r14, ACSR
        in      r15, ACSR               ; 49
        out     PORTD, codeC            ; 50    C: +0.5 µs
        out     PORTB, r29              ; 51    audio switch closed
        ldi     r31, 11                 ; 52    40 cycles
        rcall   delay
        nop                             ; 92
        nop
        in      r17, ACSR               ; 94    +4.9 µs (breezeway): high unless in a broad pulse
        andi    r17, 0x20               ;       clamp = comparator high, on line starts only
        lsl     r17                     ;       (PD6 = bit 5 shifted)
        mov     r30, r19
        andi    r30, 0x01
        dec     r30                     ;       FF at a line start, 00 at mid-line
        and     r17, r30
        or      r17, codeC              ; 101
        ldi     r31, 1                  ; 102   10 cycles
        rcall   delay
        nop                             ; 112
        out     PORTD, r17              ; 113   clamp on: +6.9 µs
        ldi     r31, 5                  ; 114   22 cycles
        rcall   delay
        nop                             ; 136
        out     PORTD, codeC            ; 137   clamp off: +9.3 µs
        ldi     r30, 1 << VOL
        nop
        nop
        nop
        nop
        nop
        out     PORTD, codeD            ; 144   D: +9.9 µs (the middle of the decoder's black gap)
        out     PORTB, r30              ; 145   audio switch open: the sample is held (VOL stays on)

; --- Phase lock and half-line parity, on line starts ------------------------------------------------------------------
        sbrc    r19, 0
        rjmp    field_sync
        ldi     r21, 0xC0               ; 0xC0 + low samples: earlier edge -> shorter half line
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
        sbrc    r15, 5                  ; no sync at a line start: this is mid-line, move the parity
        ori     r19, 0x01               ; (the main loop flips it back for the next interrupt)

; --- Field sync: the 5th broad pulse in a row was the first half of line 3 or the second half of line 315 ------------
field_sync:
        inc     r20
        sbrc    r16, 5
        clr     r20
        cpi     r20, 5
        brne    next_half
        ori     r19, 0x04               ; field found
        ldi     r23, 5                  ; this half line: h 5, second half of line 3 (field 1) ...
        clr     r24
        sbrc    r19, 0
        rjmp    next_half
        ldi     r23, low(630)           ; ... or h 630, line 316 (field 2)
        ldi     r24, high(630)

; --- Half line of the next interrupt ----------------------------------------------------------------------------------
next_half:
        inc     r23
        brne    nh_1
        inc     r24
nh_1:   cpi     r23, low(HALF_LINES)
        ldi     r31, high(HALF_LINES)
        cpc     r24, r31
        brne    codes
        clr     r23
        clr     r24

; --- Codes for the next half line: r31:r30 = h, down the regions of the frame ----------------------------------------
codes:
        ldi     codeA, VIDEO
        ldi     codeB, VIDEO
        ldi     codeC, VIDEO
        ldi     codeD, VIDEO
        sbrs    r19, 2
        rjmp    audio                   ; field not found yet: pass through
        mov     r30, r23
        mov     r31, r24
        REGION  5, audio                ;    0-4     lines 1-3: field sync (broad pulses), as received
        REGION  5, equalizing           ;    5-9     3.5-5.5: post-equalizing pulses
        REGION  16, audio               ;   10-25    6-13.5: VBI, as received
        REGION  6, blanked              ;   26-31    14-16.5
        REGION  5, group                ;   32-36    17-19: second broad group
        REGION  9, blanked              ;   37-45    19.5-23.5
        REGION  574, picture            ;   46-619   24-310.5
        REGION  5, equalizing           ;  620-624   311-313: pre-equalizing pulses
        REGION  5, audio                ;  625-629   313.5-315.5: field sync, as received
        REGION  5, equalizing           ;  630-634   316-318: post-equalizing pulses
        REGION  17, audio               ;  635-651   318.5-326.5: VBI, as received
        REGION  6, blanked              ;  652-657   327-329.5
        REGION  5, group                ;  658-662   330-332: second broad group
        REGION  9, blanked              ;  663-671   332.5-336.5
        REGION  572, picture            ;  672-1243  337-622.5
        REGION  1, audio                ; 1244       623: as received (the decoder passes its line sync)
        rjmp    equalizing              ; 1245-1249  623.5-625.5: pre-equalizing pulses

picture:
        ldi     codeA, INVERTED         ; keep the inversion up to -0.5 µs
        ldi     codeD, INVERTED         ; and invert again from +9.9 µs
        sbrs    r23, 0
        rjmp    audio                   ; line start (h even): video around the sync, burst and back porch
        ldi     codeB, INVERTED         ; mid-line: inverted all through
        ldi     codeC, INVERTED
        rjmp    audio

blanked:                                ; inverted from -0.5 µs: no sync, white level (A stays video: it would
        ldi     codeB, INVERTED         ; race the decoder's own switch at -4.4 µs after a VBI line)
        ldi     codeC, INVERTED
        ldi     codeD, INVERTED
        rjmp    audio

group:                                  ; broad pulse from 0H
        ldi     codeC, SYNC
        ldi     codeD, SYNC
        rjmp    audio

equalizing:                             ; no equalizing pulse: black all through
        ldi     codeA, BLACK
        ldi     codeB, BLACK
        ldi     codeC, BLACK
        ldi     codeD, BLACK

audio:
        ldi     r29, (1 << SOMN) | (1 << VOL) ; mid-line: normal audio path
        sbrc    r19, 0
        ldi     r29, (1 << SOMI) | (1 << VOL) ; line start: inverted audio path

; =====================================================================================================================
; Wait for the next overflow, sample the comparator for the field sync search, reload Timer0
; =====================================================================================================================
wait_overflow:
        in      r31, TIFR
        sbrs    r31, 1
        rjmp    wait_overflow
        out     TIFR, r31               ; clear TOV0 (no second interrupt)
        in      r16, ACSR               ; about +20 µs: low only inside a broad pulse
        in      r31, TCNT0              ; next overflow 0x100 - r21 + 3 cycles from here
        add     r31, r21
        out     TCNT0, r31
        ldi     r21, 0xC3
        reti

delay:                                  ; 3 * r31 + 7 cycles with the LDI and RCALL (r31 >= 1)
        dec     r31
        brne    delay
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
        clr     zero
        out     PORTD, zero
        ldi     r31, 1 << VOL
        out     PORTB, r31
        out     GIMSK, zero
        out     ACSR, zero
        clr     r19
        clr     r20
        ldi     r21, 0xC3
        ldi     r23, 1
        clr     r24
        ldi     codeA, VIDEO
        ldi     codeB, VIDEO
        ldi     codeC, VIDEO
        ldi     codeD, VIDEO
        ldi     r29, 0
        ldi     r31, 0x01               ; Timer0 at the CPU clock
        out     TCCR0, r31
        ldi     r31, 0x02               ; Timer0 overflow interrupt
        out     TIMSK, r31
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
