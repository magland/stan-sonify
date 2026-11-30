// One posterior's page: its description, model and statistics, and the full Listen panel.
import { useCallback, useEffect, useMemo, useState } from 'react'
import ListenPanel from '../components/ListenPanel'
import { pageUrl, setListenParams, type ListenLink } from '../link'
import { loadPosterior, mixingLabel, fmt, fmtInt, type Loaded } from './data'

interface Props {
  name: string
  initial?: ListenLink   // listen settings from a link
  back: () => void
}

export default function PosteriorPage({ name, initial, back }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let stop = false
    loadPosterior(name).then((l) => { if (!stop) setLoaded(l) }, (e: Error) => { if (!stop) setError(e.message) })
    return () => { stop = true }
  }, [name])

  const meta = loaded?.meta
  // The posterior's default channels, the second and third of them in the scatter plot, and
  // anything a link sets.
  const initialListen = useMemo(() => ({
    channels: meta?.channels, x: meta?.channels[1], y: meta?.channels[2], ...definedOnly(initial ?? {}),
  }), [meta, initial])
  const makeLink = useCallback((l: Required<ListenLink>) => {
    const p = new URLSearchParams()
    p.set('posterior', name)
    setListenParams(p, l)
    return { url: pageUrl(p) }
  }, [name])

  const backLink = (
    <a className="back-link" href="./gallery.html" onClick={(e) => { e.preventDefault(); back() }}>← All models</a>
  )
  if (error) return <>{backLink}<p className="error">Could not load {name}: {error}</p></>
  if (!loaded || !meta) return <>{backLink}<p className="status">Loading {name}…</p></>

  const mix = mixingLabel(meta)
  const statRows = meta.quantities.filter((q) => !q.endsWith('__') || q === 'lp__')
  return (
    <>
      {backLink}
      <section className="gallery-detail">
        <div className="section-head">
          <h2>{meta.name}</h2>
          <span className={`mix-label mix-${mix.level}`}>{mix.label}</span>
        </div>
        <p className="description">
          Model <code>{meta.model}</code>, data <code>{meta.data}</code>
          {meta.keywords.length > 0 && <> · {meta.keywords.join(', ')}</>}
          {meta.urls && <> · <a href={meta.urls} target="_blank" rel="noreferrer">source</a></>}
          <br />
          {fmtInt(meta.num_parameters ?? 0)} parameters, {fmtInt(statRows.length)} available to listen to
          {' '}· {meta.chains} chains of {fmtInt(meta.draws_per_chain)} draws, the first {fmtInt(meta.warmup)} of each warmup
          {' '}· sampled with CmdStan {meta.stan_version} in {fmt(meta.sample_seconds, 2)} s
          <br />
          After warmup: max R̂ {fmt(meta.max_rhat, 4)}, min ESS {meta.min_ess_bulk ? fmtInt(Math.round(meta.min_ess_bulk)) : '–'} of {fmtInt(meta.chains * meta.sampling)},
          {' '}divergent transitions per chain {meta.divergences_per_chain?.join(', ') ?? '–'}, mean tree depth {fmt(meta.mean_treedepth, 2)}
        </p>
        <div className="gallery-detail-body">
          <details>
            <summary>Stan model</summary>
            <pre className="code-block">{meta.code}</pre>
          </details>
          <details>
            <summary>Quantities (post-warmup statistics)</summary>
            <div className="summary-scroll">
              <table>
                <thead><tr><th>quantity</th><th>mean</th><th>sd</th><th>R̂</th><th>ESS bulk</th><th>ESS tail</th></tr></thead>
                <tbody>
                  {statRows.map((q) => {
                    const s = meta.quantity_stats[q]
                    return (
                      <tr key={q}>
                        <td className="name">{q}</td><td>{fmt(s?.mean)}</td><td>{fmt(s?.sd)}</td>
                        <td className={(s?.rhat ?? 0) > 1.01 ? 'warn' : ''}>{s?.rhat ? s.rhat.toFixed(3) : '–'}</td>
                        <td>{s?.ess_bulk ? fmtInt(Math.round(s.ess_bulk)) : '–'}</td>
                        <td>{s?.ess_tail ? fmtInt(Math.round(s.ess_tail)) : '–'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </section>
      <ListenPanel result={loaded.draws} name={meta.name} makeLink={makeLink} initial={initialListen} />
    </>
  )
}

const definedOnly = (o: ListenLink) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as ListenLink
