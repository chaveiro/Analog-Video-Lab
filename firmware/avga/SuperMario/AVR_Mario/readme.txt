Finally, i found some time to write a collision detector and to form a nice sidescrolling game engine on top of the AVGA driver which fits to ATMEGA168.
Few fords about the AVGA: AVR, clocked 19.6608MHz will generate 4bit pixel stream and SYNC signal. The stream is converted to R,G,B with simple, 
9 rezistor video DAC. Resulting signals can be connected via SCART connector to a PAL device like TV, VCR etc. Resolution is 192x144, 16 colors per pixel.
EAGLE 4.11 schematics and PCB layout  are included in zip file.
Note that this is the alpha-version, it's not a game yet, it's just a demonstration of what's also possible to do with theese awesome MCUs :-)
Well, now it becomes a matter of developping a graphical game rather than exhaustively optimizing all the subroutines...
So i'm looking for someone enthusiastic who would help me with this project :)
A level editor needs to be written, to generate special formatted-levels with special compression to fit in an AVR, i suggest mega324, mega644...
I'm also looking for someone to make the AVGA driver generate NTSC signal. I'cant do that since i don't have any device that accepts NTSC in RGB-SYNC form.
The AVR probably must be bit overclocked to handle it... Now it still works PAL-only. 
Soon, i'm goin to release AVGA 0.2 source with sound support, double buffering, bug fixes etc.
If you're interested, contact me at md@unicode.cz or ICQ# 206-779-315. I'm looking forward! :)


Enjoy the game preview ;-)
Jerry9871
