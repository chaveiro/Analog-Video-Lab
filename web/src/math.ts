/** `value` limited to [min, max]. */
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** `value` to at most `digits` decimals, for display (NTSC 29.97 fps, 63.556 µs lines). */
export const round = (value: number, digits: number) => Number(value.toFixed(digits))
