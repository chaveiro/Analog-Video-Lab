#include "demo.i"

		.global	l_twobit

l_twobit:
		DE103				;	t246

		ldi	r22, 0x33		; 1
		ldi	r23, 0x67		; 1
		sbrc	r19, 0			; \_ 2
		ldi	r23, 0x76		; /
		mov	r24, r23		; 1
		subi	r24, 256-0x11		; 1
		mov	r25, r24		; 1
		subi	r25, 256-0x11		; 1

		ldi	r26, 0x00		; 1
		ldi	r27, 0x02		; 1

		sbis	GPIOR0, GFLAG_DBLBUF	; \_ 2
		ldi	r26, 0x80		; /
		sbis	GPIOR0, GFLAG_DBLBUF	; \_ 2
		ldi	r27, 0x03		; /

		ldi	r30, 12			; 1
		mov	r16, r15		; 1
		dec	r16			; 1
		lsr	r16			; 1
		lsr	r16			; 1
		lsr	r16			; 1
		mul	r30, r16		; 2

		add	r26, r0			; 1
		adc	r27, r1			; 1
1:
		subi	r30, 1			; 1
		brcs	5f			; 1/2

		ld	r17, X+			; 2
		ldi	r18, 4			; 1
2:
		movw	r20, r22		; 1
		lsl	r17			; 1
		brcc	3f			; \_ 2
		movw	r20, r24		; /
3:		lsl	r17			; 1
		brcc	4f			; \_ 2
		mov	r20, r21		; /
4:		out	PORTD, r20		; 1	t385 (+16n)

		dec	r18			; 1
		breq	1b			; 1/2

		DE4
		rjmp	2b			; 2
5:
		DE9				;	t9
		out	PORTD, r2		; 1
		rjmp	endofline		; t19
