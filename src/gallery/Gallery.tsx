// The posteriordb gallery: posteriors sampled ahead of time by pipeline/sample.py. The front
// page lists them with a play button per chain (ListView); a posterior's own page
// (?posterior=<name>) has its details and the full Listen panel (PosteriorPage). Nothing is
// compiled or sampled here.
import { useEffect, useState } from 'react'
import { pageUrl, parseLink } from '../link'
import { loadIndex, type Index } from './data'
import ListView from './ListView'
import PosteriorPage from './PosteriorPage'

// In development, re-read the index this often, to pick up posteriors as a batch runs. An
// uploaded version does not change.
const POLL_MS = import.meta.env.DEV ? 10000 : 0

const routeOf = () => new URLSearchParams(location.search).get('posterior')

export default function Gallery() {
  // Listen settings in the URL apply to the posterior the page was opened on.
  const [opened] = useState(() => ({ posterior: routeOf(), listen: parseLink(location.search).listen }))
  const [route, setRoute] = useState<string | null>(routeOf)
  const [index, setIndex] = useState<Index | null>(null)
  const [indexError, setIndexError] = useState<string | null>(null)

  useEffect(() => {
    let stop = false
    const load = () => loadIndex()
      .then((j) => { if (!stop) { setIndex(j); setIndexError(null) } })
      .catch((e: Error) => { if (!stop) setIndexError(e.message) })
    void load()
    const t = POLL_MS ? setInterval(load, POLL_MS) : undefined
    return () => { stop = true; clearInterval(t) }
  }, [])

  // Browser back and forward move between the list and posteriors' pages.
  useEffect(() => {
    const onPop = () => setRoute(routeOf())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const open = (name: string) => {
    const p = new URLSearchParams()
    p.set('posterior', name)
    window.history.pushState(null, '', pageUrl(p))
    setRoute(name)
    window.scrollTo(0, 0)
  }
  const back = () => {
    window.history.pushState(null, '', `${location.origin}${location.pathname}`)
    setRoute(null)
  }

  return (
    <div className="app gallery">
      <header>
        <h1><a href="./gallery.html" onClick={(e) => { e.preventDefault(); back() }}>Sonification of Sampling</a></h1>
      </header>
      {route
        ? <PosteriorPage key={route} name={route} back={back} initial={route === opened.posterior ? opened.listen : undefined} />
        : <ListView index={index} indexError={indexError} open={open} />}
    </div>
  )
}
