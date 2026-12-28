import { useState } from 'react'
import { Action } from './button'
import { Icon, StageIcon } from './icons'
import { Walkthrough } from './walkthrough'
import { ActivityLog, Configuration, Metrics, state, type Status } from './overview'
import './group.css'

export type Route = Status & {route:string; capture_running:boolean; delivery_running:boolean}
type Side = 'source' | 'destination'
export type Command = {side:Side; alias:string; run:boolean}

function alias(route:Route, side:Side) {
  return (side === 'source' ? route.config?.source_ref : route.config?.destination_ref) || 'default'
}

function label(route:Route,side:Side) {
  const value = route[side].split(' / ').at(-1)!
  return value === 'redis' ? 'Redis' : value === 'elasticsearch' ? 'Elasticsearch' : value
}

function pending(routes:Route[]) {
  return routes.reduce((sum, r) => sum + (r.progress?.pending ?? 0), 0)
}

export function groupState(routes:Route[]) {
  if (!routes.some(r => r.running)) return 'Paused'
  if (routes.some(r => state(r) === 'Attention')) return 'Attention'
  if (routes.some(r => !r.capture_running || !r.delivery_running)) return 'Partial'
  return routes.some(r => state(r) === 'Starting') ? 'Starting' : 'Running'
}

function Connections({side,routes,change,busy}: {
  side:Side; routes:Route[]; change:(cmd:Command)=>void; busy:boolean
}) {
  const sources = side === 'source'
  const names = [...new Set(routes.map(r => alias(r,side)))]
  return <div className="flow-column">
    <h3>{sources?'Sources':'Destinations'} <small>{names.length}</small></h3>
    {names.map(name => {
      const related = routes.filter(r => alias(r,side) === name)
      const first = related[0]
      const running = related.every(r => sources ? r.capture_running : r.delivery_running)
      const active = related.some(r => sources ? r.capture_running : r.delivery_running)
      const failed = related.some(r => r.health?.[side]?.includes('retry'))
      const connected = related.every(r => r.health?.[side] === (sources ? 'streaming' : 'connected'))
      const title = label(first,side)
      const type = sources || !first.config?.kind || first.config.kind === 'postgres' ? 'PostgreSQL' : title
      const action = running ? 'Pause' : 'Resume'
      const subtitle = !active ? 'Paused' : failed ? 'Retrying' : !running ? 'Partially paused' : connected ? (sources?'Capturing':'Connected') : 'Connecting'
      return <div className={'connection-node '+side+(!running?' stopped':'')} key={name}>
        <StageIcon stage={side}/>
        <div className="node-copy">
          <small>{type} · {name}</small>
          <strong>{title}</strong>
          <span className={failed || !running ? 'warning' : 'muted'}>{subtitle}{!sources && ' · '+pending(related)+' pending'}</span>
        </div>
        <Action variant={running?'pause':'resume'} icon={running?'pause':'play'} disabled={busy || related.some(r=>!r.running)}
          aria-label={action+' '+side+' '+title} title={action+' '+side+' '+title}
          onClick={()=>change({side,alias:name,run:!running})}>{action}</Action>
      </div>
    })}
  </div>
}

function Flow({routes,change,busy}: {routes:Route[]; change:(cmd:Command)=>void; busy:boolean}) {
  const [details,setDetails] = useState(false)
  const bytes = routes.reduce((n,r)=>n+(r.progress?.bytes??0),0)
  const held = routes.some(r=>!r.delivery_running && r.capture_running)
  const matched = routes.every(r=>r.progress?.capture && r.progress.capture===r.progress.delivery && !r.progress.pending)
  const arrow = (live:boolean) => <div className={'link '+(live?'live':'')} aria-hidden="true"><i/><Icon name="forward"/></div>
  return <section className="card flow">
    <div className="card-title"><h2>Replication path</h2><Walkthrough/></div>
    <div className="group-flow">
      <Connections routes={routes} side="source" change={change} busy={busy}/>
      {arrow(routes.some(r=>r.capture_running))}
      <div className="flow-column">
        <h3>Durable queues <small>{routes.length}</small></h3>
        <button className="node queue group-queue" aria-expanded={details} onClick={()=>setDetails(!details)}>
          <StageIcon stage="queue"/>
          <span className="node-copy">
            <small>SQLite · {routes.length} {routes.length===1?'route':'routes'}</small>
            <strong>{pending(routes).toLocaleString()} pending</strong>
            <span className="muted">{bytes.toLocaleString()} B buffered</span>
          </span>
          <Icon name="info"/>
        </button>
      </div>
      {arrow(routes.some(r=>r.delivery_running))}
      <Connections routes={routes} side="destination" change={change} busy={busy}/>
    </div>
    {details && <div className="explanation">Each route has its own queue. Pausing a destination keeps its changes on disk until delivery resumes. Pausing a source stops new capture while already queued changes can still be delivered.</div>}
    {held && <div className="explanation">Capture continues for paused destinations. Resume delivery to drain their queues.</div>}
    <div className="positions">
      <span>Each route tracks its own log positions.</span>
      <div className={matched?'synced':'warning'}><Icon name={matched?'check':'latency'}/>{matched?'All checkpoints match':'Delivery pending'}</div>
    </div>
  </section>
}

function routeName(route:Route) {
  return label(route,'source')+' → '+label(route,'destination')
}

export function GroupView({routes,view,change,busy,open,recover}: {
  routes:Route[]; view:string; change:(cmd:Command)=>void; busy:boolean; open:()=>void; recover:(route:string)=>void
}) {
  const [selected,setSelected] = useState(routes[0].route)
  const current = routes.find(r=>r.route===selected) ?? routes[0]
  const [all,setAll] = useState(routes.length===1)
  const select = <label className="route-select">Route
    <select value={current.route} onChange={e=>setSelected(e.target.value)}>
      {routes.map(r=><option key={r.route} value={r.route}>{routeName(r)}</option>)}
    </select>
  </label>
  if(view==='Activity log')return <>{select}<ActivityLog status={current} key={current.route}/></>
  if(view==='Configuration')return <>{select}<Configuration status={current}/></>
  const total = routes.reduce((n,r)=>n+(r.progress?.delivered??0),0)
  return <>
    <Flow routes={routes} change={change} busy={busy}/>
    {routes.some(r=>r.alert) && routes.filter(r=>r.alert).map(r=><div className="notice" role="alert" key={r.route}>
      {routeName(r)} · {r.alert}
      {r.recoverable && <Action icon="restore" busy={busy} onClick={()=>recover(r.route)}>Rebuild into separate targets</Action>}
    </div>)}
    <section className="card route-list">
      <div className="card-title"><h2>Route checkpoints</h2><small>{total.toLocaleString()} deliveries across all routes</small></div>
      <div className="route-scroll">
        <table>
          <thead><tr><th>Route</th><th>Capture LSN</th><th>Delivery LSN</th><th>Pending</th><th>Delivery</th></tr></thead>
          <tbody>{routes.map(r=><tr key={r.route} className={r.route===current.route?'selected-route':''}>
            <td><button aria-pressed={r.route===current.route} onClick={()=>{setSelected(r.route);setAll(true)}}>{routeName(r)}</button></td>
            <td><code>{r.progress?.capture || '—'}</code></td><td><code>{r.progress?.delivery || '—'}</code></td>
            <td className={r.progress?.pending?'warning':''}>{r.progress?.pending ?? 0}</td>
            <td>{!r.delivery_running?'Paused':r.health?.destination==='connected'?'Connected':r.health?.destination?.includes('retry')?'Retrying':'Connecting'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <div className="headline"><h2>{routeName(current)}</h2>
      <Action variant="quiet" icon="activity" aria-expanded={all} onClick={()=>setAll(!all)}>{all?'Hide route details':'Show route details'}</Action>
    </div>
    {all && <><Metrics key={current.route} status={current}/><ActivityLog status={current} compact open={open}/></>}
  </>
}
