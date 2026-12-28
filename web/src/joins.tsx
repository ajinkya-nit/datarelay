import { useEffect, useState } from 'react'
import { Action } from './button'
import { Icon } from './icons'
import { useEndpoints, type Table } from './connections'
import './joins.css'

type Input = { pipeline: string; source: string; table: string; columns: Table['columns'] }
type Result = { columns: string[]; rows: (string | null)[][]; more: boolean }
type Catalog = { tables: Input[]; views: string[] }
type Request = (url: string, body?: unknown, signal?: AbortSignal) => Promise<Response>

function Results({ data }: { data: Result }) {
  return <section className="card joined-results">
    <div className="card-title">
      <h2>Combined rows</h2>
      <small>{data.more ? 'Showing 50 rows' : data.rows.length + (data.rows.length === 1 ? ' row' : ' rows')}</small>
    </div>
    <div className="joined-scroll">
      <table>
        <thead><tr>{data.columns.map(column => <th key={column}>{column}</th>)}</tr></thead>
        <tbody>{data.rows.map((row, i) => <tr key={i}>{row.map((cell, j) =>
          <td key={j}>{cell === null ? <span className="muted">NULL</span> : cell}</td>
        )}</tr>)}</tbody>
      </table>
    </div>
    {!data.rows.length && <p className="empty">No matching rows yet. Check the join columns and both pipelines.</p>}
  </section>
}

function JoinBuilder({ tables, request, path, saved }: {
  tables: Input[]; request: Request; path: string; saved: (name: string) => void
}) {
  const [left, setLeft] = useState(tables.find(t => t.table === 'orders') ?? tables[0])
  const [right, setRight] = useState(tables.find(t => t.table === 'shipments' && t.source !== left?.source)
    ?? tables.find(t => t.source !== left?.source))
  const [leftKey, setLeftKey] = useState(left?.columns.find(c => c.key)?.name ?? '')
  const [rightKey, setRightKey] = useState(right?.columns.find(c => c.name === 'order_id')?.name ?? '')
  const [mode, setMode] = useState('left')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<Result>()
  if (!left || !right) return <div className="panel">Replicate tables from two different sources to this PostgreSQL destination to create a joined view.</div>

  function resetPreview() {
    setPreview(undefined)
    setError('')
  }

  async function run(save: boolean) {
    setBusy(true)
    setError('')
    try {
      const response = await request(path, {
        left: left!.table, right: right!.table, left_key: leftKey, right_key: rightKey, mode,
        name: save ? name : ''
      })
      if (save) saved(name)
      else setPreview(await response.json())
    } catch (err) { setError(String(err)) }
    finally { setBusy(false) }
  }

  function input(side: 'left' | 'right', selected: Input, key: string) {
    return <div className="join-input">
      <label>{side === 'left' ? 'First table' : 'Second table'}
        <select value={selected.table} onChange={e => {
          const next = tables.find(t => t.table === e.target.value)!
          if (side === 'left') {
            setLeft(next)
            setLeftKey(next.columns.find(c => c.key)?.name ?? '')
            if (next.source === right?.source) {
              setRight(tables.find(t => t.source !== next.source))
              setRightKey('')
            }
          } else {
            setRight(next)
            setRightKey('')
          }
          resetPreview()
        }}>
          {tables.filter(t => side === 'left' || t.source !== left?.source).map(t =>
            <option key={t.table} value={t.table}>{t.source.split(' / ').at(-1)} · {t.table}</option>)}
        </select>
      </label>
      <small>Pipeline {selected.pipeline}</small>
      <label>Join column
        <select aria-label={side + ' join column'} value={key} onChange={e => {
          if (side === 'left') setLeftKey(e.target.value)
          else setRightKey(e.target.value)
          resetPreview()
        }}>
          <option value="">Select a column</option>
          {selected.columns.map(c => <option key={c.name} value={c.name}>{c.name} · {c.type}</option>)}
        </select>
      </label>
    </div>
  }

  return <>
    <section className="panel join-builder">
      <fieldset disabled={busy}>
        <div className="join-pair">{input('left', left, leftKey)}<Icon name="pipeline"/>{input('right', right, rightKey)}</div>
        <label>Join type
          <select value={mode} onChange={e => { setMode(e.target.value); resetPreview() }}>
            <option value="left">Left join · Keep every row from the first table</option>
            <option value="inner">Inner join · Keep matching rows only</option>
          </select>
        </label>
        <div className="join-actions">
          <Action icon="search" disabled={!leftKey || !rightKey} onClick={() => run(false)}>Preview rows</Action>
          {preview && <>
            <label>View name<input placeholder="order_details" value={name} onChange={e => setName(e.target.value)}/></label>
            <Action variant="primary" icon="add" disabled={!/^[a-z][a-z0-9_]{0,31}$/.test(name)} onClick={() => run(true)}>Save view</Action>
          </>}
        </div>
      </fieldset>
      {error && <p className="warning mt-3" role="alert">{error}</p>}
    </section>
    {preview && <Results data={preview}/>}
  </>
}

export function JoinedViews({ request }: { request: Request }) {
  const { endpoints, error: connectionError } = useEndpoints(request)
  const [destination, setDestination] = useState('default')
  const [catalog, setCatalog] = useState<Catalog>()
  const [view, setView] = useState('')
  const [data, setData] = useState<Result>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const path = '/api/joins/' + encodeURIComponent(destination)

  useEffect(() => {
    const abort = new AbortController()
    setCatalog(undefined)
    setData(undefined)
    setError('')
    request(path, undefined, abort.signal).then(r => r.json()).then((value: Catalog) => {
      if (abort.signal.aborted) return
      setCatalog(value)
      setView(old => value.views.includes(old) ? old : value.views[0] ?? '')
    }).catch(err => { if (!abort.signal.aborted) setError(String(err)) })
    return () => abort.abort()
  }, [path, revision])

  useEffect(() => {
    if (!view || !catalog) return
    const abort = new AbortController()
    let timer: number
    async function update() {
      try {
        const response = await request(path + '/' + encodeURIComponent(view), undefined, abort.signal)
        const result = await response.json()
        if (!abort.signal.aborted) { setData(result); setError('') }
      } catch (err) { if (!abort.signal.aborted) setError(String(err)) }
      if (!abort.signal.aborted) timer = window.setTimeout(update, 5000)
    }
    update()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [view, path, catalog])

  return <>
    <div className="headline"><h1>Joined views</h1></div>
    <p className="muted">Combine tables from different sources in one PostgreSQL destination. Each pipeline updates independently.</p>
    <section className="panel join-select">
      <label>Destination
        <select value={destination} onChange={e => { setDestination(e.target.value); setView('') }}>
          {endpoints.filter(e => e.side === 'destination' && e.kind === 'postgres').map(e =>
            <option key={e.name} value={e.name}>{e.address}</option>)}
        </select>
      </label>
      <label>View
        <select value={view} onChange={e => { setView(e.target.value); setData(undefined); setError('') }}>
          {catalog?.views.map(name => <option key={name}>{name}</option>)}
          <option value="">Create a view</option>
        </select>
      </label>
    </section>
    {(error || connectionError) && <p role="alert" className="notice">{error || connectionError}</p>}
    {catalog && !view && <JoinBuilder key={path} tables={catalog.tables} request={request} path={path}
      saved={name => { setView(name); setRevision(n => n + 1) }}/>}
    {view === 'order_shipments' && <div className="card join-summary">
      <div><small>ecommerce</small><strong>orders.id</strong></div>
      <span>Left join</span>
      <div><small>warehouse</small><strong>shipments.order_id</strong></div>
      <p>Orders without a shipment show NULL in the shipment columns. Multiple shipments produce one row each.</p>
    </div>}
    {data && <Results data={data}/>}
  </>
}
