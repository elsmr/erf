import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as wait } from 'node:timers/promises'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** On the box packages/server/api.ts serves the API and icons; `pnpm dev` has mock/api.ts for them. */
const mockApi: Plugin = {
  name: 'mock-api',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      // By name, not an import: the box builds this without mock/.
      const { handle, waitOf } = await server.ssrLoadModule('/mock/api.ts')
      const { method = 'GET', url = '/', headers } = req
      const icon = /^\/(apps\/[a-z0-9]+\/icon\.svg)$/.exec(url)?.[1]
      const real = icon && path.resolve(import.meta.dirname, '../..', icon)
      if (real && existsSync(real)) return res.setHeader('content-type', 'image/svg+xml').end(readFileSync(real))
      const body = JSON.parse((await text(req)) || '{}')
      await wait(waitOf(url, headers.referer))
      const answer: Response | undefined = handle(method, url, headers.referer, body, headers['x-erf-proof'])
      if (!answer) {
        // The icons that are files, as Vite serves what is in this directory.
        if (url.startsWith('/apps/')) req.url = `/mock${url}`
        return next()
      }
      res.writeHead(answer.status, Object.fromEntries(answer.headers))
      if (answer.headers.get('content-type') !== 'text/event-stream') return res.end(await answer.text())
      // One that goes on until the page closes it.
      const reader = answer.body!.getReader()
      res.on('close', () => void reader.cancel())
      for (let part = await reader.read(); !part.done; part = await reader.read()) res.write(part.value)
      res.end()
    })
  },
}

/** Set by `pnpm dev:login`, which has a real server. */
const target = process.env.ERF_SERVER

export default defineConfig({
  plugins: [react(), tailwindcss(), ...(target ? [] : [mockApi])],
  // Of its own, so that it can run next to `pnpm dev`.
  cacheDir: target ? 'node_modules/.vite-login' : undefined,
  server: target ? { proxy: { '^/(api|apps|auth|\\.well-known)/': { target } } } : {},
  // One file is fine: it comes from a box in the same house.
  build: { chunkSizeWarningLimit: 1000 },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
})
