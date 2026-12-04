import { registerHooks } from 'node:module'

// Node runs the lab's TypeScript as is (type stripping); its relative imports have no extension: add `.ts`.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.')) return next(`${specifier}.ts`, context)
      throw error
    }
  },
})
