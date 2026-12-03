#include "demo.i"

		.global	l_vu


l_vu:
		DE203				;			t246

		in	r20, PORTC		; 1
		subi	r20, 32			; 1
		brpl	1f			; \_ 2
		neg	r20			; /
1:
		lsl	r20			; 1
		lsl	r20			; 1
		ldi	r21, 127		; 1
		sub	r21, r20		; 1

		lsl	r21			; 1

		ldi	r22, 0x54		; 1
		sbrc	r19, 0			; \_ 2
		ldi	r22, 0x45		; /

		ldi	r23, 0xaa		; 1

		mov	r16, r21		; \_ 271 - 2s	\_ 307	t462
		rcall	delayxplus16		; /		|
						;		|
		out	PORTD, r22		; 1		|
						;		|
		mov	r16, r20		; \_ 17 + s	|
		rcall	delayxplus16		; /		|
						;		|
		out	PORTD, r23		; 1		|
						;		|
		mov	r16, r20		; \_ 17 + s	|
		rcall	delayxplus16		; /		/
		mov	r16, r20		; 1		\_ 307	t769
		rcall	delayxplus16		; 16 + s	|
						;		|
		out	PORTD, r22		; 1		|
						;		|
		mov	r16, r20		; \_ 17 + s	|
		rcall	delayxplus16		; /		|
						;		|
		out	PORTD, r2		; 1		|
						;		|
		mov	r16, r21		; \_ 271 - 2s	|
		rcall	delayxplus16		; /		/

		DE78				;			t1076
		rjmp	endofline		;			t19

