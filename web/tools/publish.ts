import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'

/**
 * Puts `dist/` on Cloudflare from a machine without a key of theirs, together with somebody who can call their API: an
 * assistant with the Cloudflare connector. With a key none of this is needed: `npx wrangler deploy`, from `server/`.
 *
 * 1. `node tools/publish.ts` prints the list of files. It is the body of
 *    POST /accounts/<account>/workers/scripts/bagracho/assets-upload-session
 * 2. That answers with a pass and the files Cloudflare does not have yet. Save it as {"account", "jwt", "buckets"}, and
 *    `node tools/publish.ts <file>` sends them and prints the next pass. Both last an hour and are good only for this.
 * 3. PUT /accounts/<account>/workers/scripts/bagracho puts it online: a form with one field, `metadata`, that is
 *    {"assets": {"jwt": <pass>, "config": {"_headers": <all of server/_headers>}}, "compatibility_date": "2026-12-01"}
 *
 * Behind a proxy, Node wants NODE_USE_ENV_PROXY=1 to use it.
 */
const FOLDER = 'dist'
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
}

const files = readdirSync(FOLDER, { recursive: true, withFileTypes: true })
  // `_headers` goes in the last call, not among the files.
  .filter((f) => f.isFile() && f.name !== '_headers')
  .map((f) => {
    const path = `${f.parentPath}/${f.name}`
    const kind = extname(path)
    const type = TYPES[kind]
    if (!type) throw new Error(`${path}: say in TYPES what a ${kind} is`)
    const bytes = readFileSync(path)
    // They keep the type with the contents: the same bytes under another kind of name are another file.
    const hash = createHash('sha256').update(kind).update(bytes).digest('hex').slice(0, 32)
    return { path: path.slice(FOLDER.length), type, bytes, hash }
  })

const [answer] = process.argv.slice(2)
if (!answer) {
  console.log(JSON.stringify({ manifest: Object.fromEntries(files.map((f) => [f.path, { hash: f.hash, size: f.bytes.length }])) }))
} else {
  const { account, jwt, buckets } = JSON.parse(readFileSync(answer, 'utf8')) as { account: string; jwt: string; buckets: string[][] }
  // With nothing new to send, the first pass is already the last one.
  let pass = buckets.length ? '' : jwt
  for (const [i, bucket] of buckets.entries()) {
    const form = new FormData()
    for (const hash of bucket) {
      const file = files.find((f) => f.hash === hash)
      if (!file) throw new Error('that answer is for another build: start again')
      form.append(hash, new File([file.bytes.toString('base64')], hash, { type: file.type }))
    }
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/assets/upload?base64=true`, {
      method: 'POST',
      headers: { authorization: `Bearer ${jwt}` },
      body: form,
    })
    const said = (await response.json()) as { success: boolean; errors: unknown[]; result?: { jwt?: string } }
    if (!said.success) throw new Error(`Cloudflare answered ${response.status}: ${JSON.stringify(said.errors)}`)
    console.error(`${i + 1} of ${buckets.length}: ${bucket.length} files`)
    pass ||= said.result?.jwt ?? ''
  }
  console.log(pass)
}
