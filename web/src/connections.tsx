import { useEffect, useState } from 'react'
import { Action } from './button'
import { Icon, StageIcon } from './icons'
import './connections.css'

export type Endpoint = {
  name: string
  side: 'source' | 'destination'
  kind: 'postgres' | 'redis' | 'elasticsearch'
  address: string
}
export type Table = {
  name: string
  columns: { name: string; type: string; key: boolean; nullable: boolean }[]
}
type Result = { database?: string; wal_level?: string; tables?: Table[]; elapsed_ms: number }
type Request = (url: string, body?: unknown) => Promise<Response>
export const connector = { postgres: 'PostgreSQL', redis: 'Redis', elasticsearch: 'Elasticsearch' }

export function endpointTitle(item: Endpoint) {
  return item.kind === 'postgres' ? item.address.split(' / ').at(-1) : connector[item.kind]
}

export function endpointDetails(item: Endpoint) {
  const parts = [item.name, item.address.split(' / ')[0]]
  if (item.kind === 'postgres') parts.unshift(connector[item.kind])
  else if (item.name === item.kind) parts.shift()
  return parts.join(' · ')
}

export function useEndpoints(request: Request) {
  const [endpoints, setEndpoints] = useState<Endpoint[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    request('/api/endpoints').then(r => r.json()).then(items => {
      if (active) setEndpoints(items)
    }).catch(err => { if (active) setError(String(err)) })
    return () => { active = false }
  }, [])
  return { endpoints, error }
}

function Schema({ tables, source }: { tables: Table[]; source: boolean }) {
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState(tables[0]?.name)
  const visible = tables.filter(t => t.name.toLowerCase().includes(filter.toLowerCase()))
  const table = visible.find(t => t.name === selected) ?? visible[0]
  return <div className="schema">
    <div className="schema-list">
      <input type="search" aria-label="Filter tables" placeholder="Find a table" value={filter} onChange={e => setFilter(e.target.value)}/>
      {visible.map(t => <button key={t.name} aria-pressed={t === table} onClick={() => setSelected(t.name)}>
        <span>{t.name.includes('.') ? t.name : 'public.' + t.name}</span>
        <small>{t.columns.length}</small>
      </button>)}
      {!table && <p className="muted">No matching tables</p>}
    </div>
    {table && <div className="schema-fields">
      <h2>{table.name}</h2>
      {source && !table.columns.some(c => c.key) && <p className="warning">A primary key is required for sync.</p>}
      <table>
        <thead><tr><th>Column</th><th>Type</th><th>Key</th><th>Nullable</th></tr></thead>
        <tbody>{table.columns.map(c => <tr key={c.name}>
          <td><code>{c.name}</code></td><td>{c.type}</td>
          <td>{c.key ? <span className="key-label">Primary</span> : '—'}</td><td>{c.nullable ? 'Yes' : 'No'}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </div>
}

function ConnectionCard({ item, request, create }: { item: Endpoint; request: Request; create: (source: string) => void }) {
  const [result, setResult] = useState<Result>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const source = item.side === 'source'
  async function test() {
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      const response = await request('/api/endpoints/' + item.side + '/' + encodeURIComponent(item.name) + '/test', {})
      setResult(await response.json())
    } catch (err) { setError(String(err)) }
    finally { setBusy(false) }
  }
  return <article className="card connection-card">
    <div className="connection-head">
      <StageIcon stage={item.side} kind={item.kind}/>
      <div className="connection-title"><strong>{endpointTitle(item)}</strong>
        <small>{endpointDetails(item)}</small>
      </div>
      <Action icon="activity" busy={busy} onClick={test}>{busy ? 'Testing…' : 'Test connection'}</Action>
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    {result && <div className="connection-result">
      <div className="connection-head" role="status">
        <span className="synced"><Icon name="check"/>Connected · {result.elapsed_ms} ms</span>
        {result.tables && <span className="muted">{result.tables.length} {result.tables.length===1?'table':'tables'}{source && ' · WAL ' + result.wal_level}</span>}
        {source && result.wal_level === 'logical' && result.tables?.some(t => t.columns.some(c => c.key)) &&
          <Action variant="quiet" icon="add" onClick={() => create(item.name)}>Use as source</Action>}
      </div>
      {source && result.wal_level !== 'logical' && <p className="warning">Set wal_level to logical before starting replication.</p>}
      {result.tables && result.tables.length > 0 && <Schema tables={result.tables} source={source}/>}
      {result.tables?.length === 0 && <p className="muted">No readable tables found.</p>}
    </div>}
  </article>
}

export function Connections({ request, create }: { request: Request; create: (source: string) => void }) {
  const { endpoints, error } = useEndpoints(request)
  return <>
    <div className="headline"><h1>Connections</h1></div>
    <p className="muted">Test access and explore the tables, columns and keys available for replication.</p>
    {error && <p role="alert" className="warning">{error}</p>}
    {(['source', 'destination'] as const).map(side => <section className="connection-group" key={side}>
      <h2>{side === 'source' ? 'Sources' : 'Destinations'}</h2>
      {endpoints.filter(item => item.side === side).map(item =>
        <ConnectionCard key={item.name} item={item} request={request} create={create}/>)}
    </section>)}
  </>
}
