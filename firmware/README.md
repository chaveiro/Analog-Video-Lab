# Firmware

Firmware for the V41 board (AT90S1200 @ 10 MHz + 4051 analog multiplexer, see
[the hardware notes](../hardware/README.md)). One folder per firmware; each folder has its sources, tools
and its own README.

| Folder | Firmware |
|---|---|
| [`encoder+decoder/`](encoder+decoder/README.md) | The original descrambler (decoder) and a new compatible encoder, with an optional shared key: how they work, build, keys, bring-up, tests. The browser lab runs these two. |
| [`overlay/`](overlay/README.md) | Text overlay: locks to a PAL signal and writes a text from the EEPROM at the bottom left of the picture. |
