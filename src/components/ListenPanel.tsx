import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { Draws } from '../sampler/useSampler'
import { displayedIndices } from '../stats/summary'
import { computePCA } from '../stats/pca'
import { REST, SonificationEngine, type EngineSettings } from '../audio/engine'
import { renderWav } from '../audio/render'
import { buildLink, type ChainMode, type ListenLink, type Loudness, type RunLink } from '../link'
import { BASE_HZ, NUM_CHANNELS, robustScale, zScore } from '../audio/pitch'
import TraceStrip from '../plots/TraceStrip'
import ScatterPlot from '../plots/ScatterPlot'
import Choice from './Choice'

const fmtInt = (n: number) => n.toLocaleString('en-US')

const RATES = [100, 200, 500, 1000, 2000, 5000]
const OVERLAPS = [1, 2, 5, 10, 20, 50]
const TRAILS = [50, 100, 200, 500, 1000, 2000]
const SEGMENTS = [0.5, 1, 2, 5]   // s of each chain per turn when alternating
const GAP_SECONDS = 0.2           // silence between segments when alternating
const MAX_PCA_DIMS = 200          // PCA is quadratic in the dimension; beyond this it would stall the page
const CLIPS = [5, 10, 20, 30, 60, 0] // s of audio per WAV file; 0: to the end
const MAX_CLIP_SECONDS = 300

const TRACE_WINDOW = 2000         // draws across each trace strip (2 s at 1000 draws/s)
const STRIP_W = 380, STRIP_H = 38
const SCATTER_SIZE = 380

// One engine (and so one AudioContext) for the page.
const engine = new SonificationEngine()
// Development builds expose the engine for inspection from the browser console.
if (import.meta.env.DEV) (window as unknown as { __sonify: SonificationEngine }).__sonify = engine

interface Props {
  result: Draws
  run: RunLink & { edited: boolean }  // what was sampled, for links
  initial?: ListenLink                // starting settings, from a deep link
}

// The parent remounts this panel (via `key`) for each new set of draws, so its state
// starts fresh for every run (from `initial` where given, else defaults).
export default memo(ListenPanel)

function ListenPanel({ result, run, initial }: Props) {
  const quantities = useMemo(() => displayedIndices(result.paramNames), [result])
  const baseScales = useMemo(() => result.draws.map((x) => robustScale(x)), [result])

  // Optional principal components, appended after the model's quantities (so existing
  // indices stay valid) and usable like any other quantity.
  const pcaDims = useMemo(() => quantities.filter((q) => result.paramNames[q] !== 'lp__'), [result, quantities])
  const pcaAllowed = pcaDims.length <= MAX_PCA_DIMS
  const [pcaOn, setPcaOn] = useState(!!initial?.pca && pcaAllowed)
  const pca = useMemo(() => (pcaOn
    ? computePCA(result.draws, pcaDims, NUM_CHANNELS)
    : null), [pcaOn, result, pcaDims])
  const firstPC = result.paramNames.length
  const names = useMemo(() => (pca ? [...result.paramNames, ...pca.names] : result.paramNames), [pca, result])
  const draws = useMemo(() => (pca ? [...result.draws, ...pca.scores] : result.draws), [pca, result])
  const scales = useMemo(() => (pca ? [...baseScales, ...pca.scores.map((x) => robustScale(x))] : baseScales), [pca, baseScales])

  // Starting settings: from the deep link where it names something that exists here.
  // Default channels: the first displayed quantities (lp__ first), repeating if there are
  // fewer than NUM_CHANNELS.
  const [start] = useState(() => {
    const byName = (n: string | undefined) => {
      const q = n === undefined ? -1 : names.indexOf(n)
      return q >= 0 && (quantities.includes(q) || q >= firstPC) ? q : undefined
    }
    const m = initial?.mode
    const rate0 = initial?.rate ?? 1000, mode0: ChainMode = typeof m === 'number' && m >= result.numChains ? 'sequence' : m ?? 'sequence'
    const segment0 = initial?.segment ?? 2
    return {
      dims: [...Array(NUM_CHANNELS).keys()].map((k) => byName(initial?.channels?.[k]) ?? quantities[k % quantities.length]),
      muted: [...Array(NUM_CHANNELS).keys()].map((k) => initial?.muted?.includes(k) ?? false),
      rate: rate0, mode: mode0, segment: segment0,
      x: byName(initial?.x) ?? quantities[1 % quantities.length],
      y: byName(initial?.y) ?? quantities[2 % quantities.length],
      order: playOrder(result, mode0, Math.round(segment0 * rate0), Math.round(GAP_SECONDS * rate0)),
    }
  })
  const [dims, setDims] = useState(start.dims)
  const [muted, setMuted] = useState<boolean[]>(start.muted)
  const [rate, setRate] = useState(start.rate)
  const [overlap, setOverlap] = useState(initial?.overlap ?? 10)
  const [snap, setSnap] = useState(initial?.snap ?? false)
  const [loudness, setLoudness] = useState<Loudness>(initial?.loudness ?? '60')
  const [mode, setMode] = useState<ChainMode>(start.mode)
  const [segment, setSegment] = useState(start.segment)
  const [playing, setPlaying] = useState(false)
  const [tail, setTail] = useState(initial?.trail ?? 200)
  const [scX, setScX] = useState(start.x)
  const [scY, setScY] = useState(start.y)
  const [clip, setClip] = useState(10)
  const [clipFromHere, setClipFromHere] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [exportNote, setExportNote] = useState('')
  // The play order (draw indices and rests) and the index in it now sounding (-1: none).
  const [order, setOrder] = useState<number[]>(start.order)
  const [idx, setIdx] = useState(-1)
  const [waitingShown, setWaitingShown] = useState(false) // mirrors `waiting` for rendering

  // The draw now sounding, or during a rest the last draw played.
  const pos = useMemo(() => {
    for (let i = idx; i >= 0; i--) if (order[i] !== REST) return order[i]
    return null
  }, [order, idx])

  // While sampling continues, the draws arrive in batches and each chain's block grows, so
  // draw indices shift. Rebuild the play order for the new layout and keep the place.
  const convertFrom = (oldPer: number) => (d: number) =>
    d === REST ? REST : Math.floor(d / oldPer) * result.drawsPerChain + (d % oldPer)
  const [layout, setLayout] = useState({ per: result.drawsPerChain })
  if (layout.per !== result.drawsPerChain) {
    const newOrder = playOrder(result, mode, Math.round(segment * rate), Math.round(GAP_SECONDS * rate))
    setLayout({ per: result.drawsPerChain })
    setIdx(remapIndex(order, idx, newOrder, convertFrom(layout.per)))
    setOrder(newOrder)
  }

  // Hand the engine the new draws together with the remapped order; if playback had
  // caught up with the draws available, continue after the last one played.
  const engineLayout = useRef(result.drawsPerChain)
  const waiting = useRef(false)
  useEffect(() => {
    const oldPer = engineLayout.current
    if (oldPer !== result.drawsPerChain) {
      engineLayout.current = result.drawsPerChain
      const convert = (d: number) => (d === REST ? REST : Math.floor(d / oldPer) * result.drawsPerChain + (d % oldPer))
      if (engine.playing) engine.remap(order, convert)
      else if (waiting.current) {
        waiting.current = false
        const last = engine.lastDraw
        engine.setData({ draws, scales })
        engine.play(order, last === null ? 0 : order.indexOf(convert(last)) + 1)
        return
      }
    }
    engine.setData({ draws, scales })
  }, [draws, scales, result, order])

  const settings: EngineSettings = useMemo(
    () => ({ rate, overlap, snap, phon: loudness === 'flat' ? null : +loudness, dims, muted }),
    [rate, overlap, snap, loudness, dims, muted])
  useEffect(() => { engine.setSettings(settings) }, [settings])

  useEffect(() => {
    return () => { engine.onEnded = null; engine.stop() }
  }, [])
  // At the end of the draws available: wait for more if sampling is still running.
  const complete = result.drawsPerChain >= result.totalPerChain
  useEffect(() => {
    engine.onEnded = () => { if (complete) setPlaying(false); else waiting.current = true }
  }, [complete])

  // Follow the audio clock on each animation frame while playing.
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const loop = () => { engine.position(); setIdx(engine.orderPosition); setWaitingShown(waiting.current); raf = requestAnimationFrame(loop) }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  const orderFor = (m: ChainMode, seg: number) =>
    playOrder(result, m, Math.round(seg * rate), Math.round(GAP_SECONDS * rate))
  const play = (m = mode, seg = segment) => {
    const o = orderFor(m, seg)
    setOrder(o); setIdx(-1)
    engine.play(o); setPlaying(true)
  }
  const stop = () => { waiting.current = false; engine.stop(); setPlaying(false) }
  // Changing what is played restarts playback (or, when stopped, just resets the plots).
  const choosePlayback = (m: ChainMode, seg: number) => {
    setMode(m); setSegment(seg)
    if (playing) play(m, seg)
    else { setOrder(orderFor(m, seg)); setIdx(-1) }
  }

  // Draws just played, oldest first (rests left out), for the plots.
  const recent = useMemo(() => {
    if (idx < 0) return []
    return order.slice(Math.max(0, idx - Math.max(TRACE_WINDOW, tail) + 1), idx + 1).filter((d) => d !== REST)
  }, [order, idx, tail])

  // Render the current play order (from the start, or from the draw now shown) to a WAV
  // file with the current settings, and download it.
  const saveWav = async () => {
    const from = clipFromHere && idx >= 0 ? idx : 0
    const seconds = clip > 0 ? clip : MAX_CLIP_SECONDS
    const entries = order.slice(from, from + Math.round(seconds * rate))
    if (entries.length === 0) return
    const first = entries.find((d) => d !== REST) ?? 0
    const which = typeof mode === 'number' ? `chain${mode + 1}` : mode === 'alternate' ? 'alternating' : 'all'
    const name = `${run.example}-${which}-draw${(first % result.drawsPerChain) + 1}-${rate}dps.wav`
    setRendering(true); setExportNote('')
    try {
      const blob = await renderWav(entries, { draws, scales }, settings)
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = name
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
      setExportNote(`Saved ${name} (${(entries.length / rate).toFixed(1)} s)`)
    } catch (e) {
      setExportNote(`Could not render: ${(e as Error).message}`)
    } finally {
      setRendering(false)
    }
  }

  // Copy a link that reproduces this run and these settings; also show it in the address bar.
  const copyLink = async () => {
    const url = buildLink({ example: run.example, chains: result.numChains, draws: result.totalPerChain }, {
      rate, overlap, snap, loudness, mode, segment, pca: pcaOn, trail: tail,
      channels: dims.map((q) => names[q]), muted: muted.flatMap((m, k) => (m ? [k] : [])),
      x: names[scX], y: names[scY],
    })
    window.history.replaceState(null, '', url)
    const edits = run.edited ? ' It loads the example as published, without your edits to the code or data.' : ''
    try {
      await navigator.clipboard.writeText(url)
      setExportNote(`Link copied.${edits}`)
    } catch {
      setExportNote(`Link is in the address bar.${edits}`)
    }
  }

  // One handler per channel, stable across renders, so the (memoized) quantity dropdowns
  // are not re-rendered on every animation frame during playback; with thousands of
  // quantities that made playback stutter.
  const channelSetters = useMemo(() => [...Array(NUM_CHANNELS).keys()].map((k) =>
    (q: number) => setDims((d) => d.map((x, i) => (i === k ? q : x)))), [])
  const toggle = (k: number) => setMuted((m) => m.map((x, i) => (i === k ? !x : x)))
  const solo = (k: number) => setMuted(new Array(NUM_CHANNELS).fill(true).map((_, i) => i !== k))

  const readout = playing && waitingShown
    ? 'Waiting for more draws…'
    : pos === null
    ? (playing ? 'Starting…' : 'Stopped')
    : `Chain ${Math.floor(pos / result.drawsPerChain) + 1} · draw ${fmtInt((pos % result.drawsPerChain) + 1)} of ${fmtInt(result.drawsPerChain)}`

  const quantityOptions = useMemo(() => [
    ...quantities.map((q) => ({ value: q, label: result.paramNames[q] })),
    ...(pca ? pca.names.map((name, c) => ({ value: firstPC + c, label: `${name} (${Math.round(100 * pca.explained[c])}%)` })) : []),
  ], [quantities, result, pca, firstPC])
  // Turning PCA on shows PC1 against PC2; turning it off returns anything that used a
  // component to its default.
  const togglePCA = (on: boolean) => {
    setPcaOn(on)
    if (on) { setScX(firstPC); setScY(firstPC + 1) }
    else {
      setDims((d) => d.map((q, k) => (q >= firstPC ? quantities[k % quantities.length] : q)))
      setScX((q) => (q >= firstPC ? quantities[1 % quantities.length] : q))
      setScY((q) => (q >= firstPC ? quantities[2 % quantities.length] : q))
    }
  }
  const chainOptions: { value: ChainMode; label: string }[] = [
    { value: 'sequence', label: 'all, one after another' },
    { value: 'alternate', label: 'all, alternating' },
    ...[...Array(result.numChains).keys()].map((c) => ({ value: c, label: `chain ${c + 1}` })),
  ]

  return (
    <section className="listen">
      <div className="section-head"><h2>Listen</h2></div>

      <div className="transport">
        <button className="primary" onClick={() => (playing ? stop() : play())}>{playing ? 'Stop' : 'Play'}</button>
        <Choice label="Chains" value={mode} options={chainOptions} onChange={(m) => choosePlayback(m, segment)} />
        {mode === 'alternate' && (
          <Choice label="Segment" value={segment} title="Length of each chain's turn."
            options={SEGMENTS.map((s) => ({ value: s, label: `${s} s` }))} onChange={(s) => choosePlayback(mode, s)} />
        )}
        <span className="readout">{readout}</span>
        <div className="export">
          <Choice label="Clip" value={clip} title="Length of the WAV file."
            options={CLIPS.map((c) => ({ value: c, label: c ? `${c} s` : 'to the end' }))} onChange={setClip} />
          <Choice value={clipFromHere} title="Where the WAV file starts in the play order."
            options={[{ value: false, label: 'from the start' }, { value: true, label: 'from the current draw' }]} onChange={setClipFromHere} />
          <button className="small" onClick={() => void saveWav()} disabled={rendering}>{rendering ? 'Rendering…' : 'Save WAV'}</button>
          <button className="small" onClick={() => void copyLink()}
            title="A link that opens this example, samples it, and sets these listen settings.">Copy link</button>
        </div>
      </div>
      {exportNote && <p className="hint export-note">{exportNote}</p>}

      <div className="settings">
        <Choice label="Rate" value={rate} options={RATES.map((r) => ({ value: r, label: `${fmtInt(r)} draws/s` }))} onChange={setRate} />
        <Choice label="Overlap" value={overlap} title="Draws sounding at once in each channel."
          options={OVERLAPS.map((o) => ({ value: o, label: o === 1 ? '1 (single tone)' : `${o} draws` }))} onChange={setOverlap} />
        <Choice label="Pitch" value={snap} options={[{ value: false, label: 'continuous' }, { value: true, label: 'major scale' }]} onChange={setSnap} />
        <Choice label="Loudness" value={loudness}
          title="ISO 226 equal-loudness compensation."
          options={[
            { value: '40', label: 'equal, quiet (40 phon)' }, { value: '60', label: 'equal, moderate (60 phon)' },
            { value: '80', label: 'equal, loud (80 phon)' }, { value: 'flat', label: 'flat' },
          ]} onChange={setLoudness} />
        <label className="choice" title={pcaAllowed
          ? 'Add principal components of the parameters (each standardized; lp__ excluded) as quantities you can play and plot.'
          : `PCA is available for up to ${MAX_PCA_DIMS} parameters; this model has ${fmtInt(pcaDims.length)}.`}>
          <input type="checkbox" checked={pcaOn} disabled={!pcaAllowed} onChange={(e) => togglePCA(e.target.checked)} /> PCA
        </label>
      </div>

      <div className="listen-body">
        <div className="channel-area">
          <table className="channels">
            <thead>
              <tr>
                <th>octave (Hz)</th><th>quantity</th><th>on</th><th></th>
                <th title="Distance from the median in robust sd (2 semitones per sd).">z</th>
                <th>recent draws · histogram</th>
              </tr>
            </thead>
            <tbody>
              {[...Array(NUM_CHANNELS).keys()].reverse().map((k) => (
                <tr key={k} className={muted[k] ? 'muted' : ''}>
                  <td className="band">{BASE_HZ * 2 ** k}–{BASE_HZ * 2 ** (k + 1)}</td>
                  <td><Choice value={dims[k]} options={quantityOptions} onChange={channelSetters[k]} /></td>
                  <td><input type="checkbox" checked={!muted[k]} onChange={() => toggle(k)} /></td>
                  <td><button className="small" onClick={() => solo(k)}>Solo</button></td>
                  <td className="z">{pos === null ? '' : zScore(draws[dims[k]][pos], scales[dims[k]]).toFixed(2)}</td>
                  <td className="strip-cell">
                    <TraceStrip values={draws[dims[k]]} scale={scales[dims[k]]} recent={recent.slice(-TRACE_WINDOW)}
                      drawsPerChain={result.drawsPerChain} window={TRACE_WINDOW} dim={muted[k]} width={STRIP_W} height={STRIP_H} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="channel-actions">
            <button className="small" onClick={() => setMuted(new Array(NUM_CHANNELS).fill(false))}>All on</button>
            <span className="hint">Octave center = median · 2 semitones per robust sd</span>
          </div>
        </div>

        <div className="scatter-area">
          <div className="scatter-controls">
            <Choice label="x" value={scX} options={quantityOptions} onChange={setScX} />
            <Choice label="y" value={scY} options={quantityOptions} onChange={setScY} />
            <Choice label="Trail" value={tail} options={TRAILS.map((t) => ({ value: t, label: `${fmtInt(t)} draws` }))} onChange={setTail} />
          </div>
          <ScatterPlot xs={draws[scX]} ys={draws[scY]} xLabel={names[scX]} yLabel={names[scY]}
            recent={recent} drawsPerChain={result.drawsPerChain} tail={tail} size={SCATTER_SIZE} />
          <p className="hint">Grey: all draws · line: recent draws of the current chain</p>
        </div>
      </div>
    </section>
  )
}

// The play order for a chain mode. Chains are contiguous blocks of draws. When alternating,
// each chain plays segDraws draws in turn, with gapDraws rests (silence) after each turn;
// then the next stretch of every chain follows. While sampling is still running, "one
// after another" plays only the first chain (whose draws keep arriving); the others follow
// once all draws are in.
function playOrder(result: Draws, mode: ChainMode, segDraws: number, gapDraws: number): number[] {
  const per = result.drawsPerChain, C = result.numChains
  const block = (c: number, from: number, to: number) => Array.from({ length: to - from }, (_, j) => c * per + from + j)
  if (typeof mode === 'number') return block(mode, 0, per)
  if (mode === 'sequence') return [...Array(result.drawsPerChain < result.totalPerChain ? 1 : C).keys()].flatMap((c) => block(c, 0, per))
  const out: number[] = []
  const seg = Math.max(1, segDraws)
  for (let start = 0; start < per; start += seg) {
    for (let c = 0; c < C; c++) {
      out.push(...block(c, start, Math.min(per, start + seg)))
      for (let g = 0; g < gapDraws; g++) out.push(REST)
    }
  }
  return out
}

// Index in newOrder of the entry at oldIdx in oldOrder (via the last draw at or before it,
// plus any rests after that draw); -1 if none.
function remapIndex(oldOrder: number[], oldIdx: number, newOrder: number[], convert: (d: number) => number): number {
  for (let q = oldIdx; q >= 0; q--) {
    if (oldOrder[q] === REST) continue
    const i = newOrder.indexOf(convert(oldOrder[q]))
    return i < 0 ? -1 : Math.min(newOrder.length - 1, i + (oldIdx - q))
  }
  return -1
}
