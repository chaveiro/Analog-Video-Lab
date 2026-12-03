#include "demo.i"

		.global	l_thinsine

l_thinsine:
		DE365				;		t246

		ldi	r20, 0x77		; 1

		in	r30, GPIOR1		; 1
		add	r30, r19		; 1
		add	r30, r19		; 1
		add	r30, r19		; 1
		ldi	r31, hi8(sine)		; 1
		lpm	r16, Z			; 3
		subi	r16, 0x80		; 1

		ldi	r21, 255		; 1		t621
		sub	r21, r16		; 1
		rcall	delayxplus16		; 16 + r16
		out	PORTD, r20		; 1		t639 + r16
		DE3
		mov	r16, r21		; 1
		out	PORTD, r2		; 1
		rcall	delayxplus16		; 16 + 255 - r16

		DE238				;		t916
		rjmp	endofline		;		t19
