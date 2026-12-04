import type { PlannedVideoDriver } from '../videoDriver'

/**
 * VGA (640×480 at 60 Hz, 31.47 kHz lines): planned, not implemented yet. Not a composite signal: separate R, G, B
 * levels and H / V sync lines, so it needs a board output with several channels (a `vga-dac` board driver), its own
 * renderer and scope channels, and chains of boards that generate their picture (no Source TV).
 */
export const vgaDriver: PlannedVideoDriver = {
  name: 'VGA',
  description: 'VGA 640×480 at 60 Hz, RGB + H / V sync',
}
