import path from 'node:path'
import { text } from 'node:stream/consumers'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** On the box server/api.ts serves the API and icons; `pnpm dev` has mock/api.ts for them. */
const mockApi: Plugin = {
  name: 'mock-api',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      // By name, not an import: the box builds this without mock/.
      const { handle } = await server.ssrLoadModule('/mock/api.ts')
      const { method = 'GET', url = '/', headers } = req
      const body = JSON.parse((await text(req)) || '{}')
      const answer: Response | undefined = handle(method, url, headers.referer, body, headers['x-erf-proof'])
      if (!answer) {
        // The icons that are files, as Vite serves what is in this directory.
        if (url.startsWith('/apps/')) req.url = `/mock${url}`
        return next()
      }
      res.writeHead(answer.status, Object.fromEntries(answer.headers))
      res.end(await answer.text())
    })
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss(), mockApi],
  // One file is fine: it comes from a box in the same house.
  build: { chunkSizeWarningLimit: 1000 },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
})
