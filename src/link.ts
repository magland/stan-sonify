// Deep links: the URL's query string can choose the example, the sampling settings and the
// listen settings, and start sampling right away. "Copy link" in the Listen panel builds
// one from the current state. Parameters (all optional):
//
//   example   example id (see examples.ts)
//   chains    number of chains
//   draws     draws per chain
//   run=1     start sampling on load (audio still waits for Play: browsers require a click)
//   rate      draws per second
//   overlap   draws sounding at once per channel
//   pitch     continuous | major
//   loudness  40 | 60 | 80 | flat
//   play      all (one after another) | alternate | a chain number (1-based)
//   segment   seconds per chain's turn when alternating
//   ch        quantity names for the channels, lowest octave first (e.g. lp__,x1,x2,z.1,z.2,z.3)
//   mute      muted channels, 1-based from the lowest octave (e.g. 1,3)
//   pca=1     add principal components (PC1, PC2, ... can then appear in ch, x, y)
//   x, y      quantities in the scatter plot
//   trail     draws in the scatter plot's trail

export type Loudness = 'flat' | '40' | '60' | '80'
// Which chains to play: all one after another, all alternating in short segments, or one (0-based).
export type ChainMode = 'sequence' | 'alternate' | number

export interface ListenLink {
  rate?: number
  overlap?: number
  snap?: boolean
  loudness?: Loudness
  mode?: ChainMode
  segment?: number
  channels?: string[]
  muted?: number[]     // 0-based channel indices
  pca?: boolean
  x?: string
  y?: string
  trail?: number
}

export interface RunLink {
  example: string
  chains: number
  draws: number
}

export interface AppLink {
  example?: string
  chains?: number
  draws?: number
  run: boolean
  listen: ListenLink
}

const positive = (v: string | null) => {
  if (v === null) return undefined
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
const list = (v: string | null) => (v === null || v === '' ? undefined : v.split(','))

export function parseLink(search: string): AppLink {
  const p = new URLSearchParams(search)
  const int = (k: string) => { const n = positive(p.get(k)); return n === undefined ? undefined : Math.round(n) }
  const pitch = p.get('pitch'), loud = p.get('loudness'), play = p.get('play')
  const chain = play !== null ? int('play') : undefined
  return {
    example: p.get('example') ?? undefined,
    chains: int('chains'),
    draws: int('draws'),
    run: p.get('run') === '1',
    listen: {
      rate: positive(p.get('rate')),
      overlap: int('overlap'),
      snap: pitch === 'major' ? true : pitch === 'continuous' ? false : undefined,
      loudness: loud === 'flat' || loud === '40' || loud === '60' || loud === '80' ? loud : undefined,
      mode: play === 'all' ? 'sequence' : play === 'alternate' ? 'alternate' : chain !== undefined ? chain - 1 : undefined,
      segment: positive(p.get('segment')),
      channels: list(p.get('ch')),
      muted: list(p.get('mute'))?.map((m) => Math.round(Number(m)) - 1).filter((k) => k >= 0),
      pca: p.get('pca') === '1' ? true : undefined,
      x: p.get('x') ?? undefined,
      y: p.get('y') ?? undefined,
      trail: int('trail'),
    },
  }
}

// A link to this page that reproduces a run and its listen settings, and starts sampling.
export function buildLink(run: RunLink, l: Required<ListenLink>): string {
  const p = new URLSearchParams()
  p.set('example', run.example)
  p.set('chains', String(run.chains))
  p.set('draws', String(run.draws))
  p.set('run', '1')
  setListenParams(p, l)
  return pageUrl(p)
}

// This page's URL with the given query parameters.
export function pageUrl(p: URLSearchParams): string {
  // URLSearchParams escapes commas and brackets; they are safe in a query string and
  // easier to read (quantity names such as beta[93]).
  const q = p.toString().replace(/%2C/g, ',').replace(/%5B/g, '[').replace(/%5D/g, ']')
  return `${location.origin}${location.pathname}?${q}`
}

// The listen settings as query parameters (see the list at the top).
export function setListenParams(p: URLSearchParams, l: Required<ListenLink>) {
  p.set('rate', String(l.rate))
  p.set('overlap', String(l.overlap))
  p.set('pitch', l.snap ? 'major' : 'continuous')
  p.set('loudness', l.loudness)
  p.set('play', l.mode === 'sequence' ? 'all' : l.mode === 'alternate' ? 'alternate' : String(l.mode + 1))
  if (l.mode === 'alternate') p.set('segment', String(l.segment))
  p.set('ch', l.channels.join(','))
  if (l.muted.length) p.set('mute', l.muted.map((k) => k + 1).join(','))
  if (l.pca) p.set('pca', '1')
  p.set('x', l.x)
  p.set('y', l.y)
  p.set('trail', String(l.trail))
}
