#include <avr/pgmspace.h>

#include "tvtext/tvtext.h"
#include "credits.h"

// The credits under the Tetris and Snake title logos: the original author, the sound, the repository.
void draw_credits(void) {
	tvtext_cursor_move(5, 11);
	tvtext_puts_P(PSTR("Ben Ryves 2009"));
	tvtext_cursor_move(1, 12);
	tvtext_puts_P(PSTR("Sound by Chaveiro 2026"));
	tvtext_cursor_move(2, 13);
	tvtext_puts_P(PSTR("github.com/chaveiro/"));
	tvtext_cursor_move(4, 14);
	tvtext_puts_P(PSTR("Analog-Video-Lab"));
}
