import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Native Codex manifests inherit the thread's working directory. The
// portable Agent Plugins format instead launches in its own package root.
// Only the program location is local to this machine, never the PDF root.
export async function prepareDesktop() {
  const base = fileURLToPath(new URL('../plugins/codex-pdf/', import.meta.url))
  const desktop = fileURLToPath(new URL('../desktop/codex-pdf/', import.meta.url))
  const server = path.join(base, 'dist', 'server.cjs')
  await Promise.all([fs.access(server), fs.access(path.join(base, 'dist', 'reader.html'))])
  await fs.mkdir(desktop, { recursive: true })
  const config = { mcpServers: { 'codex-pdf': { command: 'node', args: [server] } } }
  await Promise.all([
    ...['.codex-plugin', 'assets', 'skills'].map((part) =>
      fs.cp(path.join(base, part), path.join(desktop, part), { recursive: true }),
    ),
    fs.writeFile(path.join(desktop, '.mcp.json'), JSON.stringify(config, null, 2) + '\n'),
  ])
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await prepareDesktop()
