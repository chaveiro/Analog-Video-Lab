import type { ColorMode, SourceSignal } from '../drivers/video/videoDriver'

/** The Source TV's signal toggles: the standard whose encoder makes the source (`encoder`, a video driver name such as
 *  'pal' or 'ntsc', chosen on its own: the boards get that signal whatever their standard), or null for the signal
 *  model of the boards' standard; and the encoder's colour mode (kept while the model is shown). */
export type SourceView = { encoder: string | null; colorMode: ColorMode }

export const sourceSignalOf = (view: SourceView): SourceSignal => (view.encoder ? view.colorMode : 'model')
