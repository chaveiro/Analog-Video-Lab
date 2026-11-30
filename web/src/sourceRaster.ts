/** Raster a video standard expects; every driver provides these. */
export type RasterGeometry = {
  readonly rasterWidth: number
  readonly rasterHeight: number
}

const pixelsCache = new Map<string, Promise<Uint8ClampedArray | null>>()

/**
 * RGBA pixels of a still image source (e.g. a test card) scaled to the driver raster,
 * or null if it cannot be read (load error, or a remote image without CORS).
 */
export function loadImagePixels(url: string, geometry: RasterGeometry): Promise<Uint8ClampedArray | null> {
  const { rasterWidth: width, rasterHeight: height } = geometry
  const cacheKey = `${width}x${height} ${url}`
  const cached = pixelsCache.get(cacheKey)
  if (cached) return cached

  const request = new Promise<Uint8ClampedArray | null>((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (!context) return resolve(null)
      context.drawImage(image, 0, 0, width, height)
      try {
        resolve(context.getImageData(0, 0, width, height).data)
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => resolve(null)
    image.src = url
  })

  pixelsCache.set(cacheKey, request)
  return request
}
