import express from 'express'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const app = express()
const root = path.dirname(fileURLToPath(import.meta.url))

app.disable('x-powered-by')
app.get('/healthz', (_req, res) => res.json({ ok: true }))
app.use(express.static(path.join(root, 'dist')))
app.use((_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')))

const port = Number(process.env.PORT ?? 8080)
app.listen(port, '0.0.0.0', () => console.log(`Analog Video Lab listening on :${port}`))
