// The gallery's front page: one row per posterior, with a play/pause button for each chain.
// A chain plays with the posterior's default channels and the standard settings; the
// posterior's own page (click its name) has everything else.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { engine } from '../audio/sharedEngine'
import { NUM_CHANNELS, robustScale, type Scale } from '../audio/pitch'
import { loadPosterior, mixingLabel, fmt, fmtInt, type Entry, type Index, type Loaded } from './data'

const RATE = 1000 // draws per second

interface Props {
  index: Index | null
  indexError: string | null
  open: (name: string) => void
}

type SortKey = 'name' | 'trouble'

export default function ListView({ index, indexError, open }: Props) {
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<SortKey>('name')
  const player = useChainPlayer()

  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase()
    const ok = (index?.posteriors ?? []).filter((e) => e.status === 'ok')
      .filter((e) => !f || e.name.toLowerCase().includes(f) || e.keywords.some((k) => k.toLowerCase().includes(f)))
    return sort === 'name' ? ok : [...ok].sort((a, b) => trouble(b) - trouble(a))
  }, [index, filter, sort])
  const failed = (index?.posteriors ?? []).filter((e) => e.status !== 'ok')

  return (
    <>
      <div className="summary-controls">
        <input type="search" placeholder="Search models" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <label className="choice">Sort{' '}
          <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
            <option value="name">A–Z</option>
            <option value="trouble">hardest to sample first</option>
          </select>
        </label>
        <span className="hint">{index ? `${fmtInt(rows.length)} models` : 'Loading…'}</span>
      </div>
      {indexError && <p className="error">Could not load the gallery: {indexError}</p>}
      {player.error && <p className="error">{player.error}</p>}

      <ul className="gallery-list">
        {rows.map((e) => {
          const active = player.current?.name === e.name ? player.current : null
          return (
            <Row key={e.name} entry={e} open={open} toggle={player.toggle}
              activeChain={active?.chain ?? -1} playing={!!active?.playing} loading={!!active?.loading}
              progress={active ? player.progress : null} paused={player.pausedFor(e.name)} />
          )
        })}
      </ul>
      {failed.length > 0 && (
        <p className="hint">Not sampled ({fmtInt(failed.length)}): {failed.map((e) => e.name).join(', ')}.</p>
      )}
      <footer>
        Models and data from <a href="https://github.com/stan-dev/posteriordb" target="_blank" rel="noreferrer">posteriordb</a>.
      </footer>
    </>
  )
}

// Larger for posteriors that were harder to sample.
function trouble(e: Entry) {
  return Math.log(e.max_rhat ?? 1) * 100 + 1 / Math.max(1, e.min_ess_bulk ?? Infinity) * 1000
}

interface RowProps {
  entry: Entry
  open: (name: string) => void
  toggle: (name: string, chain: number) => void
  activeChain: number
  playing: boolean
  loading: boolean
  progress: number | null          // fraction played of the active chain
  paused: Map<number, number>      // chain -> fraction played when paused
}

const Row = memo(function Row({ entry: e, open, toggle, activeChain, playing, loading, progress, paused }: RowProps) {
  const mix = mixingLabel(e)
  const chains = e.chains ?? 4, warmup = e.warmup ?? 1000, per = e.draws_per_chain ?? 5000
  const details = `max R̂ ${fmt(e.max_rhat, 4)} · min ESS ${e.min_ess_bulk ? fmtInt(Math.round(e.min_ess_bulk)) : '–'}`
    + ` of ${fmtInt(chains * (per - warmup))} · ${e.divergences ?? 0} divergent transitions`
  const warmupFrac = warmup / per
  return (
    <li className="gallery-row">
      <div className="gallery-row-name">
        <a href={`?posterior=${encodeURIComponent(e.name)}`} onClick={(ev) => { ev.preventDefault(); open(e.name) }}>{e.name}</a>
        <span className="hint">{e.num_parameters !== undefined ? `${fmtInt(e.num_parameters)} parameters` : ''}</span>
      </div>
      <span className={`mix-label mix-${mix.level}`} title={details}>{mix.label}</span>
      <div className="chain-buttons">
        {[...Array(chains).keys()].map((c) => {
          const isActive = c === activeChain
          const frac = isActive && progress !== null ? progress : paused.get(c) ?? 0
          const icon = isActive && loading ? '…' : isActive && playing ? '❚❚' : '▶'
          return (
            <button key={c} className={`chain-button${isActive && playing ? ' playing' : ''}`}
              style={{ '--p': frac, '--w': warmupFrac } as React.CSSProperties}
              title={`${isActive && playing ? 'Pause' : 'Play'} chain ${c + 1} (${fmtInt(per)} draws, ${fmt(per / RATE, 2)} s; the first ${fmtInt(warmup)} are warmup)`}
              onClick={() => toggle(e.name, c)}>
              <span className="chain-icon">{icon}</span> {c + 1}
            </button>
          )
        })}
      </div>
    </li>
  )
})

// Plays one chain of one posterior at a time; a second click pauses, a third resumes where
// it left off. Progress follows the audio clock.
function useChainPlayer() {
  const [current, setCurrent] = useState<{ name: string; chain: number; playing: boolean; loading: boolean } | null>(null)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)
  // Where each paused chain stopped: "name#chain" -> order index (and the chain's length).
  const [pausedAt, setPausedAt] = useState(new Map<string, { idx: number; len: number }>())
  const active = useRef<{ key: string; len: number } | null>(null)
  const token = useRef(0)
  const scales = useRef(new WeakMap<Loaded, Scale[]>())

  const remember = useCallback((key: string, idx: number, len: number) =>
    setPausedAt((m) => new Map(m).set(key, { idx, len })), [])
  const forget = useCallback((key: string) =>
    setPausedAt((m) => { const n = new Map(m); n.delete(key); return n }), [])

  const toggle = useCallback(async (name: string, chain: number) => {
    const key = `${name}#${chain}`
    const t = ++token.current
    setError(null)
    // Pause whatever is playing (remembering where it was).
    if (engine.playing && active.current) {
      remember(active.current.key, Math.max(0, engine.orderPosition), active.current.len)
      engine.stop()
      if (active.current.key === key) { active.current = null; setCurrent((c) => c && { ...c, playing: false }); return }
    }
    setCurrent({ name, chain, playing: false, loading: true })
    let loaded: Loaded
    try { loaded = await loadPosterior(name) } catch (e) {
      if (t === token.current) { setError(`Could not load ${name}: ${(e as Error).message}`); setCurrent(null) }
      return
    }
    if (t !== token.current) return // another button was pressed meanwhile
    const { meta, draws } = loaded
    let sc = scales.current.get(loaded)
    if (!sc) { sc = draws.draws.map((x) => robustScale(x)); scales.current.set(loaded, sc) }
    const dims = [...Array(NUM_CHANNELS).keys()].map((k) =>
      Math.max(0, meta.quantities.indexOf(meta.channels[k] ?? meta.channels[k % meta.channels.length])))
    engine.setData({ draws: draws.draws, scales: sc })
    engine.setSettings({ rate: RATE, overlap: 10, snap: false, phon: 60, dims, muted: new Array(NUM_CHANNELS).fill(false) })
    const per = draws.drawsPerChain
    const order = Array.from({ length: per }, (_, j) => chain * per + j)
    const resume = pausedAt.get(key)
    const from = resume && resume.idx < per - 1 ? resume.idx : 0
    active.current = { key, len: per }
    engine.onEnded = () => {
      if (active.current?.key !== key) return
      active.current = null
      forget(key)
      setCurrent((c) => c && { ...c, playing: false })
      setProgress(0)
    }
    engine.play(order, from)
    setProgress(from / per)
    setCurrent({ name, chain, playing: true, loading: false })
  }, [pausedAt, remember, forget])

  // Follow the audio clock while playing.
  useEffect(() => {
    if (!current?.playing) return
    let raf = 0
    const loop = () => {
      engine.position()
      const len = active.current?.len
      if (len) setProgress(Math.max(0, engine.orderPosition) / len)
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [current?.playing])

  // Leaving the list (e.g. for a posterior's page) stops playback.
  useEffect(() => () => { engine.onEnded = null; engine.stop() }, [])

  // Paused positions per chain for one posterior, as fractions (stable while unchanged, so
  // rows that are not playing skip re-rendering).
  const pausedCache = useRef(new Map<string, Map<number, number>>())
  const pausedFor = useCallback((name: string) => {
    const m = new Map<number, number>()
    for (const [k, v] of pausedAt) {
      const [n, c] = [k.slice(0, k.lastIndexOf('#')), +k.slice(k.lastIndexOf('#') + 1)]
      if (n === name) m.set(c, v.idx / v.len)
    }
    const prev = pausedCache.current.get(name)
    if (prev && prev.size === m.size && [...m].every(([c, f]) => prev.get(c) === f)) return prev
    pausedCache.current.set(name, m)
    return m
  }, [pausedAt])

  return { current, progress, error, toggle, pausedFor }
}
