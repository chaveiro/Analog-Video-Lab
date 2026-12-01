; =====================================================================
; OVERLAY for the V41 / TVRabo board (AT90S1200 @ 10 MHz, same hardware)
; Genlocked text overlay: a text from EEPROM, in a black box at the bottom
; left of the PAL picture that enters on X1 pin 20.
;
;  * The picture passes through unchanged (4051 X0, code vn). On the text
;    lines the 4051 switches to black (pr) for the box and to the inverted
;    video (vi) for the letter pixels. The board has no fixed white level:
;    inverted video is white where the picture behind it is black.
;  * Lock: every line the sync edge is sampled with 1-cycle resolution
;    (0.1 us) and the rest of the line is timed by Timer0 from that edge.
;    PB3 (VCXO pull) alternates every line, so the crystal runs at its centre.
;    Lines are counted from the broad (field-sync) pulses: 2 broad second
;    half-lines = field 1 (lines 1, 2), 3 = field 2 (lines 313..315).
;  * Text: EEPROM[0] = N (1..11), EEPROM[1..N] = ASCII text, then 7 row bytes
;    per distinct glyph (5x7 font). tools/overlaytext.py (this folder) writes it; the
;    characters are mapped to their glyphs at power-up.
;  * Size on screen: 0.5 us per pixel, 4 lines per pixel row in each field
;    (8 frame lines), 3.1 us per character.
; Verified only in an emulator, not on real hardware.
; =====================================================================
	.device AT90S1200

	.equ	ACSR	= 0x08
	.equ	DDRD	= 0x11
	.equ	PORTD	= 0x12
	.equ	DDRB	= 0x17
	.equ	PORTB	= 0x18
	.equ	EECR	= 0x1C
	.equ	EEDR	= 0x1D
	.equ	EEAR	= 0x1E
	.equ	WDTCR	= 0x21
	.equ	TIMER	= 0x32
	.equ	TCCRO	= 0x33
	.equ	TIFR	= 0x38
	.equ	TIMSK	= 0x39
	.equ	GIMSK	= 0x3B
	.equ	EERE	= 0x00

; 4051 codes (PD3..PD5)
	.equ	vn	= 0x00	; video as received
	.equ	pr	= 0x08	; black
	.equ	vi	= 0x20	; inverted video
	.equ	LETTER	= vi	; letter pixels
	.equ	BOXC	= pr	; box around the letters

; layout
	.equ	MAXCH	= 11	; characters per line (box width ~35 us)
	.equ	PADT	= 2	; box-only lines above the text (per field)
	.equ	PADB	= 2	; ... and below
	.equ	BLK	= PADT + 7*4 + PADB	; lines of the box per field
	.equ	TOP1	= 266	; first box line, field 1 (bottom of the picture)
	.equ	TOP2	= TOP1 + 313	; same place in field 2

; timing, in CPU cycles (0.1 us)
	.equ	T_CLON	= 35	; clamp pulse (PB4) in the back porch, after the line reference P
	.equ	T_CLOFF	= 55
	.equ	T_BOX	= 98	; box start, after P
	.equ	T_WIN	= 244	; edge window (lock range 243..245), after the overflow 256 cycles after the box start

; registers
;   r0..r10	glyph base address in EEPROM per character (bit 7 set = space)
;   r11..r21	current pixel row of each character (bit 7 = leftmost pixel)
	.def	tmp	= r22
	.def	cur	= r23	; pixel row being drawn
	.def	nch	= r24	; characters left on the line
	.def	nn	= r25	; N, the number of characters
	.def	row	= r26	; glyph row (0..6) for the next prerender
	.def	lnl	= r27	; line number 1..625 (low)
	.def	lnh	= r28	; (high)
	.def	flg	= r29
	.def	ZL	= r30	; pointer into the register file (ld / st)
	.def	zero	= r31	; always 0: Z high byte, and the vn code

; bits of flg
	.equ	BCNT	= 0x07	; bits 0..2: broad second half-lines in a row
	.equ	F_TEXT	= 3	; this line draws the text row
	.equ	F_BOX	= 4	; this line draws the empty box
	.equ	F_NEW	= 5	; this line loads glyph rows 6..10 first (0..5: end of the line before)
	.equ	F_ON	= 6	; the EEPROM holds a valid text

; glyph row of one character: @1 := EEPROM[@0 + row], 0 for a space (12 cycles)
.macro	GROW
	mov	tmp,@0
	add	tmp,row
	out	EEAR,tmp
	sbi	EECR,EERE
	in	@1,EEDR
	sbrc	@0,7
	clr	@1
.endmacro

; return a fixed time after Timer0 reaches @0: the 0..3 cycles of polling delay
; are compensated, so the code after it runs at an exact time. Uses tmp.
.macro	WAITT
wt:	in	tmp,TIMER
	cpi	tmp,@0
	brlo	wt
	subi	tmp,@0
	sbrc	tmp,1
	rjmp	w23
	sbrc	tmp,0
	rjmp	w1
	nop
	nop
w1:	nop
	rjmp	wend
w23:	sbrc	tmp,0
	rjmp	wend
	rjmp	wend
wend:
.endmacro

	.org	0
	rjmp	main

; ---------------------------------------------------------------------
; one TV line. P = fixed point after the sync edge (Timer0 = 0 there)
; ---------------------------------------------------------------------
line:	out	TIMER,zero
	mov	nch,nn
	sbrs	flg,F_BOX
	rjmp	la1
	clr	r11		; empty box: no pixels
	clr	r12
	clr	r13
	clr	r14
	clr	r15
	clr	r16
	clr	r17
	clr	r18
	clr	r19
	clr	r20
	clr	r21
la1:	sbrc	flg,F_NEW
	rjmp	newrow
	wdr
	sbis	PORTB,3		; VCXO pull: alternate every line
	rjmp	vx1
	cbi	PORTB,3
	rjmp	vx2
vx1:	sbi	PORTB,3
vx2:	WAITT	T_CLON
	sbi	PORTB,4		; clamp the input in the back porch
	WAITT	T_CLOFF
	cbi	PORTB,4
	rjmp	body

; first line of a glyph row: characters 6..10 (0..5 were loaded at the end
; of the line before), around the clamp pulse
newrow:	GROW	r6,r17
	GROW	r7,r18
	WAITT	T_CLON
	sbi	PORTB,4
	GROW	r8,r19
	WAITT	T_CLOFF
	cbi	PORTB,4
	GROW	r9,r20
	GROW	r10,r21

body:	WAITT	T_BOX
	out	TIMER,zero	; reference for the rest of the line
	ldi	tmp,0x02
	out	TIFR,tmp	; no overflow pending: the next one is 256 cycles from here
	mov	tmp,flg
	andi	tmp,exp2(F_TEXT)|exp2(F_BOX)
	breq	half		; nothing to draw

; box and letters: 5 pixels of 5 cycles + a 6-cycle gap per character
draw:	ldi	tmp,BOXC
	out	PORTD,tmp	; box starts
	ldi	ZL,11
	ld	cur,Z
	nop
	nop
	nop
	nop
dl:	ldi	tmp,BOXC	; pixel 0
	sbrc	cur,7
	ldi	tmp,LETTER
	out	PORTD,tmp
	inc	ZL
	ldi	tmp,BOXC	; pixel 1
	sbrc	cur,6
	ldi	tmp,LETTER
	out	PORTD,tmp
	dec	nch
	ldi	tmp,BOXC	; pixel 2
	sbrc	cur,5
	ldi	tmp,LETTER
	out	PORTD,tmp
	nop
	ldi	tmp,BOXC	; pixel 3
	sbrc	cur,4
	ldi	tmp,LETTER
	out	PORTD,tmp
	nop
	ldi	tmp,BOXC	; pixel 4
	sbrc	cur,3
	ldi	tmp,LETTER
	out	PORTD,tmp
	ld	cur,Z		; next character
	ldi	tmp,BOXC
	nop
	out	PORTD,tmp	; gap
	brne	dl
	ldi	tmp,3		; right margin
dm:	dec	tmp
	brne	dm
	out	PORTD,zero	; box ends: picture again

; second half of the line: wait for the overflow 256 cycles after the box start
half:	in	tmp,TIFR
	sbrs	tmp,1
	rjmp	half
	out	TIFR,tmp
	in	tmp,ACSR	; broad-pulse test (sync level now = broad second half)

; line number and type of the next line
	mov	cur,flg
	andi	cur,BCNT
	sbrc	tmp,5
	rjmp	nb
	cpi	cur,7		; broad: count it
	brsh	lc
	inc	flg
	rjmp	lc
nb:	cbr	flg,BCNT	; first line after the broad pulses
	cpi	cur,2
	brne	nb3
	ldi	lnl,low(3)	; field 1: this is line 3
	ldi	lnh,high(3)
	rjmp	lc
nb3:	cpi	cur,3
	brne	lc
	ldi	lnl,low(316)	; field 2: this is line 316
	ldi	lnh,high(316)
lc:	subi	lnl,-1		; next line
	sbci	lnh,-1
	cpi	lnl,low(626)
	ldi	tmp,high(626)
	cpc	lnh,tmp
	brne	lc2
	ldi	lnl,1
	clr	lnh
lc2:	cbr	flg,exp2(F_TEXT)|exp2(F_BOX)|exp2(F_NEW)
	sbrs	flg,F_ON
	rjmp	ready
	mov	cur,lnl		; line - TOP1
	mov	tmp,lnh
	subi	cur,low(TOP1)
	sbci	tmp,high(TOP1)
	tst	tmp
	brne	f2
	cpi	cur,BLK
	brlo	inblk
f2:	mov	cur,lnl		; line - TOP2
	mov	tmp,lnh
	subi	cur,low(TOP2)
	sbci	tmp,high(TOP2)
	tst	tmp
	brne	ready
	cpi	cur,BLK
	brsh	ready
inblk:	subi	cur,PADT	; line in the box -> text line?
	brcs	isbox
	cpi	cur,7*4
	brsh	isbox
	sbr	flg,exp2(F_TEXT)
	mov	row,cur
	lsr	row
	lsr	row		; glyph row
	andi	cur,3
	brne	ready
	sbr	flg,exp2(F_NEW)	; first line of a glyph row: load characters 0..5 now
	GROW	r0,r11
	GROW	r1,r12
	GROW	r2,r13
	GROW	r3,r14
	GROW	r4,r15
	GROW	r5,r16
	rjmp	ready
isbox:	sbr	flg,exp2(F_BOX)
ready:

; ---------------------------------------------------------------------
; next sync edge: 4 samples 1 cycle apart around the expected edge
; ---------------------------------------------------------------------
	WAITT	T_WIN
	in	tmp,ACSR
	in	cur,ACSR
	in	nch,ACSR
	in	ZL,ACSR
	sbrs	tmp,5		; already at sync level: lost
	rjmp	lost
	sbrs	cur,5
	rjmp	k1
	sbrs	nch,5
	rjmp	k2
	sbrs	ZL,5
	rjmp	k3
	rjmp	lost		; no edge: lost
k1:	nop			; same delay from the edge on every path
k2:	nop
k3:	rjmp	line

; lost: pass the picture through and search the next sync edge (0.3 us jitter)
lost:	out	PORTD,zero
ls1:	wdr
	sbis	ACSR,5		; wait for the end of a sync pulse
	rjmp	ls1
ls2:	sbic	ACSR,5		; wait for the next falling edge
	rjmp	ls2
	ldi	tmp,0x02	; clear the Timer0 overflow flag the search left
	out	TIFR,tmp
	nop
	nop
	nop
	nop
	rjmp	line

; ---------------------------------------------------------------------
; power-up
; ---------------------------------------------------------------------
main:	cli
	wdr
	ldi	tmp,0x08
	out	WDTCR,tmp	; watchdog 16 ms
	ldi	tmp,0x38
	out	DDRD,tmp	; PD3..PD5: 4051 select
	ldi	tmp,0xFC
	out	DDRB,tmp
	clr	zero
	out	PORTB,zero
	out	PORTD,zero	; picture through
	out	GIMSK,zero
	out	ACSR,zero	; comparator on, no interrupt
	out	TIMSK,zero	; no interrupts: the line loop polls
	ldi	tmp,0x01
	out	TCCRO,tmp	; Timer0 = CPU clock
	clr	flg
	clr	lnl
	clr	lnh

; glyph base of every character: the first glyph is at N+1, 7 bytes each,
; in order of first appearance; a repeated character reuses its glyph
	out	EEAR,zero
	sbi	EECR,EERE
	in	nn,EEDR
	tst	nn
	breq	start		; no text (N = 0)
	cpi	nn,MAXCH+1
	brsh	start		; erased EEPROM (0xFF) or too long: no text
	sbr	flg,exp2(F_ON)
	mov	nch,nn
	inc	nch		; next free glyph
	clr	lnl		; i
mp1:	mov	tmp,lnl
	inc	tmp
	out	EEAR,tmp
	sbi	EECR,EERE
	in	row,EEDR	; character i
	ldi	tmp,0x80
	cpi	row,' '
	breq	mpst
	clr	lnh		; j
mp2:	cp	lnh,lnl
	breq	mpnew
	mov	tmp,lnh
	inc	tmp
	out	EEAR,tmp
	sbi	EECR,EERE
	in	tmp,EEDR
	cp	tmp,row
	breq	mpold
	inc	lnh
	rjmp	mp2
mpold:	mov	ZL,lnh
	ld	tmp,Z		; glyph of character j
	rjmp	mpst
mpnew:	mov	tmp,nch
	subi	nch,-7
mpst:	mov	ZL,lnl
	st	Z,tmp
	inc	lnl
	cp	lnl,nn
	brlo	mp1
	clr	lnl
	clr	lnh
start:	rjmp	lost

	.include "overlay_text.inc"

	.exit
