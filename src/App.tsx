import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { json } from '@codemirror/lang-json'
import CodeEditor from './components/CodeEditor'
import SummaryTable from './components/SummaryTable'
import RunPanel from './components/RunPanel'
import ListenPanel from './components/ListenPanel'
import { EXAMPLES, formatData } from './examples'
import { stanLanguage } from './stan/stanLanguage'
import { useSampler } from './sampler/useSampler'
import { buildLink, parseLink, type ListenLink, type RunLink } from './link'

const jsonLanguage = json()

export default function App() {
  // A deep link (see link.ts) sets the starting example and settings.
  const [link] = useState(() => parseLink(window.location.search))
  const [exampleId, setExampleId] = useState(() => (EXAMPLES.some((e) => e.id === link.example) ? link.example! : EXAMPLES[0].id))
  const example = EXAMPLES.find((e) => e.id === exampleId)!
  const [code, setCode] = useState(example.code)
  // The example's data as JSON text: inline, or fetched from public/ for large data sets.
  // `pristine` is the example's own text, to tell whether the data were edited.
  const [pristine, setPristine] = useState(() => (example.data ? { id: example.id, text: formatData(example.data) } : null))
  const [dataText, setDataText] = useState(pristine?.text ?? '')
  const [dataLoadError, setDataLoadError] = useState<string | null>(null)
  const dataReady = pristine?.id === exampleId
  const [chains, setChains] = useState(link.chains ?? 4)
  const [draws, setDraws] = useState(link.draws ?? example.draws ?? 10000)
  const { state, run } = useSampler()
  // What the latest run sampled, for links to it; `edited` if the code or data were not the example's.
  const [lastRun, setLastRun] = useState<RunLink & { edited: boolean } | null>(null)

  const dataError = useMemo(() => {
    try { JSON.parse(dataText || '{}'); return null } catch (e) { return (e as Error).message }
  }, [dataText])

  useEffect(() => {
    if (!example.dataUrl || pristine?.id === example.id) return
    let cancelled = false
    fetch(`${import.meta.env.BASE_URL}${example.dataUrl}`)
      .then((r) => { if (!r.ok) throw new Error(`${r.status} ${r.statusText}`); return r.json() })
      .then((d: Record<string, unknown>) => {
        if (cancelled) return
        const text = formatData(d)
        setPristine({ id: example.id, text })
        setDataText(text)
      })
      .catch((e: Error) => { if (!cancelled) setDataLoadError(`Could not load the example's data: ${e.message}`) })
    return () => { cancelled = true }
  }, [example, pristine])

  const chooseExample = (id: string) => {
    const e = EXAMPLES.find((x) => x.id === id)!
    setExampleId(id)
    setCode(e.code)
    setDataLoadError(null)
    if (e.data) {
      const text = formatData(e.data)
      setPristine({ id, text })
      setDataText(text)
    } else setDataText('')
    if (e.draws) setDraws(e.draws)
  }

  const busy = state.phase === 'compiling' || state.phase === 'loading' || state.phase === 'sampling'
  const onSample = () => {
    setLastRun({ example: exampleId, chains, draws, edited: code !== example.code || dataText !== pristine?.text })
    void run(code, JSON.parse(dataText || '{}'), chains, draws)
  }

  // run=1 in the link: sample once on load (once the example's data are in).
  const autoRan = useRef(false)
  useEffect(() => {
    if (link.run && !autoRan.current && dataReady) { autoRan.current = true; onSample() }
  })

  // Listen settings to start from: the example's channels and scatter axes, and for the
  // first run, anything the deep link sets.
  // (Memoized, like the panels' other props, so typing in the editors does not re-render them.)
  const runExampleId = lastRun?.example
  const initialListen = useMemo(() => {
    const e = EXAMPLES.find((x) => x.id === runExampleId)
    const fromExample: ListenLink = { channels: e?.channels, x: e?.scatter?.[0], y: e?.scatter?.[1] }
    const definedOnly = (o: ListenLink) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
    return state.runId === 1 ? { ...fromExample, ...definedOnly(link.listen) } : fromExample
  }, [runExampleId, state.runId, link])

  const result = state.result
  const makeLink = useCallback((l: Required<ListenLink>) => ({
    url: buildLink({ example: lastRun?.example ?? exampleId, chains: result?.numChains ?? chains, draws: result?.totalPerChain ?? draws }, l),
    note: lastRun?.edited ? 'It loads the example as published, without your edits to the code or data.' : undefined,
  }), [lastRun, result, exampleId, chains, draws])

  return (
    <div className="app">
      <header>
        <h1>stan-sonify</h1>
        <p className="tagline">Listen to a Stan sampler explore a posterior.</p>
      </header>

      <main>
        <section className="model">
          <div className="section-head">
            <h2>Model</h2>
            <label className="example-picker">
              Example{' '}
              <select value={exampleId} onChange={(e) => chooseExample(e.target.value)}>
                {EXAMPLES.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
              </select>
            </label>
          </div>
          <p className="description">{example.description}</p>
          <CodeEditor value={code} onChange={setCode} language={stanLanguage} minHeight="260px" maxHeight="520px" />
          <h3>Data <span className="hint">(JSON)</span></h3>
          {dataReady || !example.dataUrl
            ? <CodeEditor value={dataText} onChange={setDataText} language={jsonLanguage} minHeight="40px" maxHeight="240px" />
            : <p className={dataLoadError ? 'error' : 'status'}>{dataLoadError ?? 'Loading data…'}</p>}
          {dataError && <p className="error">Data is not valid JSON: {dataError}</p>}
        </section>

        <section className="results">
          <RunPanel
            chains={chains} setChains={setChains} draws={draws} setDraws={setDraws}
            onSample={onSample} disabled={busy || !!dataError || !dataReady} state={state}
          />
          {state.result && <SummaryTable result={state.result} />}
        </section>
      </main>

      {state.result && lastRun && (
        <ListenPanel key={state.runId} result={state.result} name={lastRun.example}
          makeLink={makeLink} initial={initialListen} />
      )}

      <footer>
        Compiled by the <a href="https://stan-playground.flatironinstitute.org" target="_blank" rel="noreferrer">Stan Playground</a>{' '}
        server; sampled in the browser with <a href="https://github.com/WardBrian/tinystan" target="_blank" rel="noreferrer">tinystan</a>.
      </footer>
    </div>
  )
}
