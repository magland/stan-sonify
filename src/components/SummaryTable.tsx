import { memo, useEffect, useMemo, useState } from 'react'
import type { Draws } from '../sampler/useSampler'
import { displayedIndices, summarize, type ParamSummary } from '../stats/summary'

const SLICE_MS = 8      // longest stretch of summarizing before yielding to the page
const MAX_ROWS = 200    // rows rendered at once; filter or sort to see others
const FILTER_FROM = 20  // show the filter and sort controls for at least this many quantities

// Significant-figure formatting that keeps columns readable.
function fmt(x: number): string {
  if (!Number.isFinite(x)) return '–'
  const a = Math.abs(x)
  if (a !== 0 && (a < 1e-3 || a >= 1e5)) return x.toExponential(2)
  return x.toPrecision(3)
}

type Order = 'model' | 'rhat'

// Memoized: re-rendering thousands of rows on every keystroke in the editors is costly.
export default memo(SummaryTable)

function SummaryTable({ result }: { result: Draws }) {
  // Computed in short slices of work, so that a large set of draws (which can arrive every
  // few seconds during sampling) never blocks the page, and with it the audio scheduler,
  // for long. (One quantity per task was too slow for thousands of quantities: browsers
  // delay nested timers by at least 4 ms.) The previous table stays up until the new one
  // is complete.
  const [rows, setRows] = useState<ParamSummary[]>([])
  useEffect(() => {
    const indices = displayedIndices(result.paramNames)
    const out: ParamSummary[] = []
    let timer = 0
    const step = (k: number) => {
      const end = performance.now() + SLICE_MS
      while (k < indices.length && performance.now() < end) {
        const i = indices[k++]
        out.push(summarize(result.paramNames[i], result.draws[i], result.numChains))
      }
      if (k === indices.length) setRows(out)
      else timer = window.setTimeout(() => step(k), 0)
    }
    timer = window.setTimeout(() => step(0), 0)
    return () => clearTimeout(timer)
  }, [result])

  // With many quantities: a filter on the name, and an ordering by R-hat (worst first) to
  // find the quantities that mix badly. At most MAX_ROWS rows are rendered.
  const [filter, setFilter] = useState('')
  const [order, setOrder] = useState<Order>('model')
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    const match = f ? rows.filter((r) => r.name.toLowerCase().includes(f)) : rows
    const sorted = order === 'rhat'
      ? [...match].sort((a, b) => (Number.isFinite(b.rhat) ? b.rhat : -Infinity) - (Number.isFinite(a.rhat) ? a.rhat : -Infinity))
      : match
    return { rows: sorted.slice(0, MAX_ROWS), total: match.length }
  }, [rows, filter, order])
  const many = rows.length >= FILTER_FROM

  return (
    <div className="summary">
      <div className="section-head"><h2>Posterior summary</h2></div>
      {many && (
        <div className="summary-controls">
          <input type="search" placeholder="Filter quantities" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <label className="choice">Order{' '}
            <select value={order} onChange={(e) => setOrder(e.target.value as Order)}>
              <option value="model">as in the model</option>
              <option value="rhat">R̂, worst first</option>
            </select>
          </label>
          <span className="hint">
            {shown.total > shown.rows.length
              ? `${shown.rows.length.toLocaleString('en-US')} of ${shown.total.toLocaleString('en-US')} shown`
              : `${shown.total.toLocaleString('en-US')} ${shown.total === 1 ? 'quantity' : 'quantities'}`}
          </span>
        </div>
      )}
      <div className={many ? 'summary-scroll' : undefined}>
        <table>
          <thead>
            <tr>
              <th>quantity</th><th>mean</th><th>sd</th><th>5%</th><th>median</th><th>95%</th>
              <th title="Rank-normalized split R-hat; above 1.01 suggests the chains disagree.">R̂</th>
            </tr>
          </thead>
          <tbody>
            {shown.rows.map((r) => (
              <tr key={r.name}>
                <td className="name">{r.name}</td>
                <td>{fmt(r.mean)}</td><td>{fmt(r.sd)}</td><td>{fmt(r.q05)}</td>
                <td>{fmt(r.median)}</td><td>{fmt(r.q95)}</td>
                <td className={r.rhat > 1.01 ? 'warn' : ''}>{Number.isFinite(r.rhat) ? r.rhat.toFixed(3) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
