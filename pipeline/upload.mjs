// Uploads gallery-data/ to the media bucket, where the deployed gallery reads it.
//
//   node pipeline/upload.mjs v1
//
// Everything goes under stan-sonify/gallery/<version>/ in the R2 bucket BUCKET (personal
// Cloudflare account), served from https://media.magland.org/stan-sonify/gallery/<version>/.
// A version's files never change, so they are cached for a year; after sampling again,
// upload to a new version and point VITE_GALLERY_DATA_URL in .github/workflows/deploy.yml at
// it. Uploads use wrangler (npx), which must be logged in to the personal account; the
// account ID is pinned, so a login to another account fails instead of uploading there.
// Files already uploaded (listed in pipeline/build/uploaded-<version>.json) are skipped, so
// an interrupted upload can be resumed by running it again. index.json goes last.

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const ACCOUNT_ID = 'cb02bd56f948bddd989c3d0e6e983c78'
const BUCKET = 'jeremy-magland-org-media'
const PUBLIC_BASE = 'https://media.magland.org'
const PARALLEL = 6

const root = path.resolve(import.meta.dirname, '..')
const version = process.argv[2]
if (!/^v\d+$/.test(version ?? '')) fail('usage: node pipeline/upload.mjs v<N>')
const prefix = `stan-sonify/gallery/${version}`
const data = path.join(root, 'gallery-data')
const index = JSON.parse(readFileSync(path.join(data, 'index.json'), 'utf8'))

const files = []
for (const e of index.posteriors) {
  if (e.status !== 'ok') continue
  for (const f of ['meta.json', 'draws.f32']) files.push(`posteriors/${e.name}/${f}`)
}
for (const f of files) if (!existsSync(path.join(data, f))) fail(`missing ${f}`)

mkdirSync(path.join(root, 'pipeline/build'), { recursive: true })
const logFile = path.join(root, `pipeline/build/uploaded-${version}.json`)
const uploaded = new Set(existsSync(logFile) ? JSON.parse(readFileSync(logFile, 'utf8')) : [])
const todo = files.filter((f) => !uploaded.has(f))
console.log(`${files.length} files, ${todo.length} to upload to ${PUBLIC_BASE}/${prefix}/`)

let next = 0, done = 0
async function worker() {
  while (next < todo.length) {
    const f = todo[next++]
    await put(f)
    uploaded.add(f)
    writeFileSync(logFile, JSON.stringify([...uploaded]))
    if (++done % 20 === 0 || done === todo.length) console.log(`${done}/${todo.length}`)
  }
}
await Promise.all([...Array(PARALLEL)].map(worker))
await put('index.json')
console.log(`done: ${PUBLIC_BASE}/${prefix}/index.json`)

function put(f) {
  const type = f.endsWith('.json') ? 'application/json' : 'application/octet-stream'
  return new Promise((resolve) => {
    const p = spawn('npx', ['wrangler', 'r2', 'object', 'put', `${BUCKET}/${prefix}/${f}`,
      '--file', path.join(data, f), '--content-type', type,
      '--cache-control', 'public, max-age=31536000, immutable', '--remote'],
    { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID } })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    p.on('close', (code) => code === 0 ? resolve() : fail(`upload of ${f} failed:\n${err}`))
  })
}

function fail(msg) {
  console.error(`error: ${msg}`)
  process.exit(1)
}
