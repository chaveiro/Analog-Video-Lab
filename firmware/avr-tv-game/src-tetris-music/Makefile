# AVR TV Game with music: avr-gcc build (tools/build.py runs it and checks the result).
# By-products go to $(BUILD) (a temp folder by default); the flash image is written here.

MCU     = atmega168
F_CPU   = 20000000UL
CC      = avr-gcc
OBJCOPY = avr-objcopy
BUILD  ?= /tmp/avr-tv-game-music
HEX     = AVR-TV-Game-Music.hex

# r14 is the video driver's SREG save register (tvtext.h): no C code may use it. char is unsigned, as in the
# original build (Snake compares chars with font codes above 127).
CFLAGS  = -mmcu=$(MCU) -DF_CPU=$(F_CPU) -Os -std=gnu99 -ffixed-r14 -funsigned-char -funsigned-bitfields \
          -ffunction-sections -fdata-sections -Wall -I.
# The sound ring is the top 256 bytes of RAM (SND_RING = 0x400, sound.h): the stack starts below it.
LDFLAGS = -mmcu=$(MCU) -mrelax -Wl,--gc-sections -Wl,--defsym=__stack=0x8003FF

SOURCES = main.c tetris.c snake.c credits.c options.c level.c rectangle.c scroll.c number.c delay.c sound.c \
          tvtext/tvtext.c tvtext/driver.S
OBJECTS = $(addprefix $(BUILD)/,$(addsuffix .o,$(basename $(SOURCES))))

all: $(HEX)

$(HEX): $(BUILD)/game.elf
	$(OBJCOPY) -O ihex -R .eeprom $< $@

$(BUILD)/game.elf: $(OBJECTS)
	$(CC) $(LDFLAGS) -o $@ $^

$(BUILD)/%.o: %.c $(wildcard *.h tvtext/*.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/%.o: %.S sound.h tvtext/tvtext.h tvtext/config.h
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/sound.o: music_data.h

music_data.h: tools/music.py $(wildcard music/*.txt)
	python3 tools/music.py

clean:
	rm -rf $(BUILD)

.PHONY: all clean
