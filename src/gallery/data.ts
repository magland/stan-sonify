// Gallery data written by pipeline/sample.py: an index of posteriors, and for each a meta
// file and its draws (warmup included).
import type { Draws } from '../sampler/useSampler'

// Where the data are served from: the dev server serves gallery-data/; the deployed site
// reads an uploaded version (pipeline/upload.mjs) named in .github/workflows/deploy.yml.
export const DATA = (import.meta.env.VITE_GALLERY_DATA_URL as string | undefined) ?? '/gallery-data/'

export interface Stat { mean: number | null; sd: number | null; rhat: number | null; ess_bulk: number | null; ess_tail: number | null }

export interface Entry {
  name: string
  model: string
  data: string
  keywords: string[]
  urls: string
  status: 'ok' | 'error' | 'timeout'
  error?: string
  chains?: number
  warmup?: number
  sampling?: number
  draws_per_chain?: number
  num_parameters?: number
  stored?: number
  max_rhat?: number | null
  min_ess_bulk?: number | null
  divergences?: number | null
  mean_treedepth?: number | null
  max_treedepth_hits?: number | null
  sample_seconds?: number
  total_seconds?: number
}

export interface Meta extends Entry {
  chains: number
  warmup: number
  sampling: number
  seed: number
  draws_per_chain: number
  quantities: string[]
  quantity_stats: Record<string, Stat | null>
  channels: string[]
  divergences_per_chain: number[] | null
  code: string
  stan_version: string
}

export interface Index { posteriors: Entry[]; updated?: string }

export async function loadIndex(): Promise<Index> {
  const r = await fetch(`${DATA}index.json`, { cache: 'no-store' })
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`)
  return r.json()
}

export interface Loaded { meta: Meta; draws: Draws }

// Recently loaded posteriors, so replaying a chain does not fetch it again.
const cache = new Map<string, Promise<Loaded>>()
const CACHE_SIZE = 8

export function loadPosterior(name: string): Promise<Loaded> {
  const hit = cache.get(name)
  if (hit) { cache.delete(name); cache.set(name, hit); return hit }
  const p = fetchPosterior(name)
  p.catch(() => cache.delete(name))
  cache.set(name, p)
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!)
  return p
}

async function fetchPosterior(name: string): Promise<Loaded> {
  const base = `${DATA}posteriors/${encodeURIComponent(name)}/`
  const [meta, buf] = await Promise.all([
    fetch(`${base}meta.json`).then((r) => { if (!r.ok) throw new Error(`meta.json: ${r.status}`); return r.json() as Promise<Meta> }),
    fetch(`${base}draws.f32`).then((r) => { if (!r.ok) throw new Error(`draws.f32: ${r.status}`); return r.arrayBuffer() }),
  ])
  const Q = meta.quantities.length, C = meta.chains, D = meta.draws_per_chain
  const all = new Float32Array(buf)
  if (all.length !== Q * C * D) throw new Error(`draws.f32 has ${all.length} values; expected ${Q * C * D}`)
  // [quantity][chain][draw] in the file; Draws keeps each quantity's chains as contiguous
  // blocks, which is the same layout.
  const draws: Draws = {
    paramNames: meta.quantities,
    draws: meta.quantities.map((_, q) => Float64Array.from(all.subarray(q * C * D, (q + 1) * C * D))),
    numChains: C, drawsPerChain: D, totalPerChain: D, seconds: meta.sample_seconds ?? 0, warmup: meta.warmup,
  }
  return { meta, draws }
}

// A plain-language description of how sampling went, from the post-warmup statistics.
export function mixingLabel(e: Entry): { label: string; level: 'good' | 'slow' | 'bad' } {
  const rhat = e.max_rhat ?? 1, ess = e.min_ess_bulk ?? Infinity
  if (rhat > 1.1) return { label: 'chains disagree', level: 'bad' }
  if (rhat > 1.01 || ess < 400) return { label: 'slow mixing', level: 'slow' }
  return { label: 'mixes well', level: 'good' }
}

export const fmtInt = (n: number) => n.toLocaleString('en-US')

export function fmt(x: number | null | undefined, digits = 3): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '–'
  const a = Math.abs(x)
  if (a !== 0 && (a < 1e-3 || a >= 1e5)) return x.toExponential(2)
  return x.toPrecision(digits)
}
