#
# Generic Makefile to build AVR applications
# Copyright (C) Albert Seward
#
# File          : Makefile
# Author(s)     : Albert Seward alse7905@student.uu.se
# Last modified : 2005-01-16
#
# Targets:
#
# make all       - Build everything, eeprom, flash, debug files.
# make debug     - Builds assember listings, symboltables, memory maps.
# make size      - Prints sections sizes.
# make upload    - Uploads flash and eeprom.
# make clean     - Delete all generated files.

# MCU name (at90s8515, atmega16, ...)
MCU = atmega168

# Show executing commands with arguments, aka old makefile-style.
# With VERBOSE = 0, you will still see warning/errors, all the important stuff
# that matters
VERBOSE = 0

# Programming hardware
# alf avr910 avrisp bascom bsd dt006 pavr picoweb 
# pony-stk200 sp12 stk200 stk500
AVRDUDE_PROGRAMMER = stk500

# Programmer connected to port (/dev/ttyS0, COM2, ...)	   
AVRDUDE_PORT = /dev/ttyS0	   

# Options for programming with avrdude
AVRDUDE_FLAGS += -V -q

# Defines
DEFS =

# Optimization flags
CFLAGS += -O2 -funsigned-char -funsigned-bitfields -fpack-struct \
-fshort-enums -ffreestanding -mcall-prologues

# Warning flags
CFLAGS += -Wall -Wstrict-prototypes -Wshadow

# Optional compiler flags.
CFLAGS += -pipe # -g

# Optional assembler flags.
ASFLAGS += 

# Optional linker flags.
LDFLAGS +=

# Output format. (srec, ihex, binary)
FORMAT = binary

# Target name (without extension).
TARGET = pacman-$(MCU)

# List source files here.
SRC += \
    video/mode0.S \
    video/video.c \
    video/sprite.c \
    pacman/misc.c \
    pacman/highscore.c \
    pacman/scene.c \
    pacman/pacman.c 
    
# List space seperated paths where to look for include files.
EXTRAINCDIRS = video

# Additional libraries
LIBS = 

all: debug default

pacman/graphics.h: util/convert pacman/graphics.png
	util/convert pacman/graphics.png pacman/graphics.h

util/convert: util/convert.c
	make -C util convert

include Makefile.rules
