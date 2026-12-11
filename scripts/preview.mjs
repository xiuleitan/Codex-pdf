import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createService } from '../src/server/service.mjs'
export async function preview(root, port = 0) {
  const dist = fileURLToPath(new URL('../plugins/codex-pdf/dist/', import.meta.url))
  const api = createService({ root: resolve(root), dist }),
    token = randomUUID()
  let base
  const server = createServer(async (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Frame-Options', 'DENY')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if ('http://' + req.headers.host !== base) {
      res.writeHead(403).end()
      return
    }
    if (req.url === '/' + token && req.method === 'GET') {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src data: blob:; font-src data: blob:; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src blob:; style-src 'unsafe-inline'; connect-src 'self' blob: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      )
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end(readFileSync(dist + '/reader.html'))
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (
      req.url !== '/api' ||
      req.method !== 'POST' ||
      req.headers.origin !== base ||
      req.headers['x-reader'] !== token
    ) {
      res.writeHead(403).end('{}')
      return
    }
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const piece of req) {
        body += piece
        if (body.length > 16 * 1024 * 1024) throw Error('请求过大')
      }
      const a = JSON.parse(body)
      res.end(JSON.stringify(api.dispatch(a)))
    } catch (e) {
      res.writeHead(400).end(JSON.stringify({ error: e.message }))
    }
  })
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
  base = 'http://127.0.0.1:' + server.address().port
  return { url: base + '/' + token, close: () => server.close() }
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await preview(process.argv[2] || process.cwd())
  console.log('仅本机可用的阅读器地址\n' + url)
}
