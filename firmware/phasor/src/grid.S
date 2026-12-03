#include "demo.i"

		.global	l_grid

l_grid:
		DE103				;	t246

		ldi	r31, hi8(sine)		; 1

		mov	r30, r19		; 1
		andi	r30, 0xf0		; 1
		lpm	r16, Z			; 3
		asr	r16			; 1

		in	r30, GPIOR1		; 1
		lsl	r30			; 1
		lsl	r30			; 1
		andi	r30, 0xf0		; 1
		add	r30, r16		; 1
		andi	r30, 0xf0		; 1

		ldi	r20, 0x88		; 1
		ldi	r21, 0x88 ^ 0x66	; 1
		sbrc	r19, 0			; \_ 2
		ldi	r21, 0x88 ^ 0x75	; /

		mov	r24, r19		; 1
		swap	r24			; 1
		andi	r24, 0xf0		; 1
		subi	r24, 0x80		; 1
		sbrc	r24, 7			; \_ 2
		neg	r24			; /
		lsr	r24			; 1
		lsr	r24			; 1

		ldi	r18, 16			; 1
5:
		lpm	r16, Z			; 3	t375	\_ 32 * 16 + 249 - 1
		subi	r30, 0x10		; 1		|
		asr	r16			; 1		|
		asr	r16			; 1		|
		asr	r16			; 1		|
		subi	r16, 256-16		; 1		|
		cp	r16, r24		; 1		|
		brlo	6f			; \_ 2		|
		out	PORTD, r20		; /	t385	|
6:						;		|
		eor	r20, r21		; 1		|
		rcall	delayxplus16		; 16 + r16	|
		out	PORTD, r2		; 1		|
		subi	r18, 1			; 1		|
		brne	5b			; 1/2		/

		DE19				;	t0
		rjmp	endofline		;	t19
