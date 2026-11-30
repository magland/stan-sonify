import fs from 'node:fs'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const here = import.meta.dirname

// Serves gallery-data/ (written by pipeline/sample.py; not in git and not part of the
// build) at /gallery-data/ during development, so the gallery can be browsed while a
// sampling batch is still running.
function galleryData(): Plugin {
  const root = path.resolve(here, 'gallery-data')
  return {
    name: 'gallery-data',
    configureServer(server) {
      server.middlewares.use('/gallery-data', (req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0])
        const file = path.resolve(root, '.' + rel)
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next()
        res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-store')
        fs.createReadStream(file).pipe(res)
      })
    },
  }
}

// The public Stan compilation server only accepts browser requests from a fixed list of
// origins. For local work those are http://127.0.0.1:3000 (dev) and http://127.0.0.1:4173
// (preview), so both servers are pinned to them.
export default defineConfig({
  base: './',
  plugins: [react(), galleryData()],
  server: { host: '127.0.0.1', port: 3000, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  worker: { format: 'es' },
  build: {
    rollupOptions: {
      // The app, and the posteriordb gallery (gallery.html).
      input: { main: path.resolve(here, 'index.html'), gallery: path.resolve(here, 'gallery.html') },
    },
  },
})
