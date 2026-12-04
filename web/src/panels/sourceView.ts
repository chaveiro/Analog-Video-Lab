import type { ColorMode, SourceSignal } from '../video-driver/videoDriver'

/** The Source TV's signal toggles: the standard's encoder (`encoded`, e.g. PAL) or the signal model, and the
 *  encoder's colour mode (kept while the model is shown). */
export type SourceView = { encoded: boolean; colorMode: ColorMode }

export const sourceSignalOf = (view: SourceView): SourceSignal => (view.encoded ? view.colorMode : 'model')
