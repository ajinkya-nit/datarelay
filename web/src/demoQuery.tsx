import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Action } from './button'
import type { Route } from './group'

export type RunDemo = (route:string,table:string)=>Promise<string>

const results:Record<string,string> = {
  products:'Stock', orders:'Quantity', shipments:'Shipped at', customers:'Customer'
}

export function DemoQuery({source,routes,disabled,run}: {
  source:string; routes:Route[]; disabled:boolean; run:RunDemo
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const tables = [...new Set(routes.flatMap(r=>Object.keys(r.demo_queries??{})))].sort()
  const [table,setTable] = useState(tables.includes('products')?'products':tables[0])
  const [busy,setBusy] = useState(false)
  const [result,setResult] = useState('')
  const [error,setError] = useState('')
  const targets = routes.filter(r=>r.demo_queries?.[table])
  const route = targets[0]
  const paused = targets.filter(r=>!r.delivery_running).length
  const queued = targets.reduce((sum,r)=>sum+(r.progress?.pending??0),0)

  async function submit() {
    setBusy(true)
    setError('')
    setResult('')
    try {
      setResult(await run(route.route,table))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the source before retrying.')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Action className="query-launch" icon="query" disabled={disabled||busy}
      aria-label={'Run query on '+source} title={disabled?'Wait for source capture to resume':'Run query on '+source}
      onClick={()=>{
        setResult('')
        setError('')
        dialog.current?.showModal()
      }}>Run query</Action>
    {createPortal(<dialog ref={dialog} className="walkthrough query-dialog" aria-label={'Run query on '+source}>
      <div className="walkthrough-header">
        <h2>Run query on {source}</h2>
        <Action variant="icon" icon="close" aria-label="Close query" onClick={()=>dialog.current?.close()}/>
      </div>
      <div className="walkthrough-body">
        <label>Source table
          <select value={table} disabled={busy} onChange={e=>{
            setTable(e.target.value)
            setResult('')
            setError('')
          }}>
            {tables.map(t=><option key={t}>{t}</option>)}
          </select>
        </label>
        <pre><code>{route.demo_queries?.[table]}</code></pre>
        <p>This writes one demo row to PostgreSQL. All pipelines tracking this table can receive the change.</p>
        <div className="query-result" role="status">
          <span>{paused} of {targets.length} routes paused</span>
          <strong>{queued.toLocaleString()} pending</strong>
        </div>
        {result && <p className="synced" role="status">Committed · {results[table]} {result}</p>}
        {error && <p className="warning" role="alert">{error}</p>}
        <div className="query-actions">
          <Action onClick={()=>dialog.current?.close()}>Close</Action>
          <Action variant="primary" icon="play" busy={busy} disabled={disabled} onClick={submit}>
            {result?'Run again':'Run query'}
          </Action>
        </div>
      </div>
    </dialog>, document.body)}
  </>
}
