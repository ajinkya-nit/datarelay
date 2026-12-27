import { createContext, useContext, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Action } from './button'
import type { Route } from './group'

export type RunDemo = (route:string,table:string)=>Promise<string>
export const DemoDefaults = createContext<Map<string,string>|undefined>(undefined)

const results:Record<string,string> = {
  products:'Stock', orders:'Quantity', shipments:'Shipped at', customers:'Customer'
}

function formatResult(table:string,value:string) {
  // Keep the full PostgreSQL timestamp in the tooltip.
  const display = table==='shipments' ? value.match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? value : value
  return results[table]+' '+display
}

export function DemoQuery({source,routes,disabled,run}: {
  source:string; routes:Route[]; disabled:boolean; run:RunDemo
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const demo = useContext(DemoDefaults)
  const tables = [...new Set(routes.flatMap(r=>Object.keys(r.demo_queries??{})))].sort()
  const key = 'datarelay.demoTable.'+routes.map(r=>r.route).sort().join(',')
  const [saved,setSaved] = useState(()=>{
    if(demo)return demo.get(key)
    try { return localStorage.getItem(key) } catch { return null }
  })
  const fallback = tables.includes('products') ? 'products' : tables[0]
  const table = saved && tables.includes(saved) ? saved : fallback
  const [draft,setDraft] = useState(table)
  const [busy,setBusy] = useState(false)
  const [result,setResult] = useState('')
  const [error,setError] = useState('')
  const route = routes.find(r=>r.demo_queries?.[table])
  const targets = routes.filter(r=>r.demo_queries?.[draft])
  const paused = targets.filter(r=>!r.delivery_running).length
  const queued = targets.reduce((sum,r)=>sum+(r.progress?.pending??0),0)

  function save() {
    if (draft!==table) {
      setResult('')
      setError('')
    }
    setSaved(draft)
    if(demo)demo.set(key,draft)
    else try { localStorage.setItem(key,draft) } catch { /* Keep the selection in memory. */ }
    dialog.current?.close()
  }

  async function submit() {
    if (!route || disabled || busy) return
    setBusy(true)
    setError('')
    try {
      // A single source write is captured by every subscribed route.
      setResult(await run(route.route,table))
    } catch (e) {
      setResult('')
      setError(e instanceof Error ? e.message : 'Check the source before retrying.')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <span className="muted" title="Default demo table">{table}</span>
    <div className="query-controls">
      <span role="status" className={result?'synced':'muted'} title={result || undefined}>
        {result ? formatResult(table,result) : 'Demo write'}
      </span>
      <Action className="query-edit" icon="edit" disabled={busy} aria-haspopup="dialog"
        aria-label={'Edit default query for '+source} title="Edit default query"
        onClick={()=>{
          setDraft(table)
          dialog.current?.showModal()
        }}><span>Edit</span></Action>
      <Action className="query-launch" icon="query" disabled={disabled||!route} busy={busy}
        aria-label={'Run query on '+source}
        title={disabled?'Wait for source capture to resume':'Write one demo row to '+source+'.'+table}
        onClick={submit}>Run query</Action>
    </div>
    {error && <span className="warning query-error" role="alert">{error}</span>}
    {createPortal(<dialog ref={dialog} className="walkthrough query-dialog" aria-label={'Edit default query for '+source}>
      <div className="walkthrough-header">
        <div><h2>Edit default query</h2><p>{source} · PostgreSQL</p></div>
        <Action variant="icon" icon="close" aria-label="Close query" onClick={()=>dialog.current?.close()}/>
      </div>
      <div className="walkthrough-body">
        <label>Source table
          <select value={draft} onChange={e=>setDraft(e.target.value)}>
            {tables.map(t=><option key={t}>{t}</option>)}
          </select>
        </label>
        <pre><code>{targets[0]?.demo_queries?.[draft]}</code></pre>
        <p>{demo?'This preset lasts until you reset the simulation or reload.':'Save the default for this source in this browser.'} Each click on <strong>Run query</strong> writes one demo row. All pipelines tracking this table can receive the change.</p>
        <div className="query-result" role="status">
          <span>{paused} of {targets.length} routes paused</span>
          <strong>{queued.toLocaleString()} pending</strong>
        </div>
        <div className="query-actions">
          <Action onClick={()=>dialog.current?.close()}>Cancel</Action>
          <Action variant="primary" icon="check" disabled={!targets.length} onClick={save}>Save default</Action>
        </div>
      </div>
    </dialog>, document.body)}
  </>
}
