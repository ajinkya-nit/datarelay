import { useState } from 'react'
import { Action } from './button'
import { Icon, StageIcon } from './icons'
import { connector, type Endpoint } from './connections'
import { ActivityLog, Configuration, Metrics, state, type Status } from './overview'
import { DemoQuery, type RunDemo } from './demoQuery'
import './group.css'

export type Route = Status & {route:string; capture_running:boolean; delivery_running:boolean; demo_queries?:Record<string,string>}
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

function Summary({routes}:{routes:Route[]}) {
  const delivered = routes.reduce((sum,r)=>sum+(r.progress?.delivered??0),0)
  const active = routes.filter(r=>r.capture_running && r.delivery_running && state(r)==='Running')
  const latencies = routes.filter(r=>r.progress?.delivery).map(r=>r.progress!.latency_ms)
  const items = [
    {icon:'delivered', name:'Rows delivered', value:delivered.toLocaleString(), tone:'blue'},
    {icon:'queue', name:'Pending changes', value:pending(routes).toLocaleString(), tone:'orange'},
    {icon:'latency', name:'Max delivery latency', value:latencies.length?Math.max(...latencies).toLocaleString():'—', unit:latencies.length?'ms':'', tone:'purple'},
    {icon:'branch', name:'Active routes', value:active.length, unit:'/ '+routes.length, tone:'cyan'}
  ] as const
  return <section className="summary" aria-label="Pipeline totals">
    {items.map(item=><div className="card stat" key={item.name}>
      <div><small>{item.name}</small><strong>{item.value} {'unit' in item && <span>{item.unit}</span>}</strong></div>
      <span className={'tile '+item.tone}><Icon name={item.icon}/></span>
    </div>)}
  </section>
}

function Connections({side,routes,change,busy,runDemo}: {
  side:Side; routes:Route[]; change:(cmd:Command)=>void; busy:boolean; runDemo?:RunDemo
}) {
  const sources = side === 'source'
  const names = [...new Set(routes.map(r => alias(r,side)))]
  return <div className={'flow-column '+side}>
    {names.map((name,index) => {
      const related = routes.filter(r => alias(r,side) === name)
      const first = related[0]
      const running = related.every(r => sources ? r.capture_running : r.delivery_running)
      const active = related.some(r => sources ? r.capture_running : r.delivery_running)
      const failed = related.some(r => r.health?.[side]?.includes('retry'))
      const connected = related.every(r => r.health?.[side] === (sources ? 'streaming' : 'connected'))
      const title = label(first,side)
      const kind = (sources ? 'postgres' : first.config?.kind || 'postgres') as Endpoint['kind']
      const action = running ? 'Pause' : 'Resume'
      const subtitle = !active ? 'Paused' : failed ? 'Retrying' : !running ? 'Partially paused' : connected ? (sources?'Capturing':'Connected') : 'Connecting'
      const backlog = pending(related)
      // Connect each equal-height row to the midpoint of the queue.
      const offset = (names.length-1)/2-index
      const height = Math.max(1,Math.abs(offset)*100)
      const y = offset>0 ? 0 : 100
      const path = offset===0 ? 'M0 50H100' : 'M0 '+y+' C55 '+y+' 45 '+(100-y)+' 100 '+(100-y)
      return <div className="node-row" key={name}>
        <svg className={'wire '+(running&&!failed?'live':'')} aria-hidden="true" preserveAspectRatio="none"
          style={{height:height+'%',top:(offset<0?50-height:50)+'%'}} viewBox="0 0 100 100">
          <path d={path}/><path className="packet" d={path}/>
        </svg>
        <div className={'connection-node'+(!running?' stopped':'')} title={name+' · '+first[side]}>
          <StageIcon stage={side} kind={kind}/>
          <div className="node-copy">
            <strong>{title}</strong>
            <small>{kind==='redis'?'Key-value store':kind==='elasticsearch'?'Search index':connector[kind]}{name!==title.toLowerCase() && ' · '+name}</small>
          </div>
          <Action className="node-toggle" variant={running?'pause':'resume'} icon={running?'pause':'play'}
            disabled={busy || related.some(r=>!r.running)} aria-label={action+' '+side+' '+title}
            title={action+' '+side+' '+title} onClick={()=>change({side,alias:name,run:!running})}/>
          <div className="node-actions">
            <span className={'node-status '+(failed||!running?'warning':connected?'synced':'muted')}>
              <i className="dot"/>{subtitle}
            </span>
            {!sources && <span className={backlog?'warning':'muted'}>{backlog.toLocaleString()} pending</span>}
            {runDemo && related.some(r=>r.demo_queries) &&
              <DemoQuery source={title} routes={related} disabled={busy||!running||!connected} run={runDemo}/>}
          </div>
        </div>
      </div>
    })}
  </div>
}

function Flow({routes,change,busy,runDemo}: {routes:Route[]; change:(cmd:Command)=>void; busy:boolean; runDemo:RunDemo}) {
  const [details,setDetails] = useState(false)
  const bytes = routes.reduce((n,r)=>n+(r.progress?.bytes??0),0)
  const held = routes.some(r=>!r.delivery_running && r.capture_running)
  const matched = routes.every(r=>r.progress?.capture && r.progress.capture===r.progress.delivery && !r.progress.pending)
  const [expanded,setExpanded] = useState(false)
  return <section className={'card flow'+(expanded?' expanded':'')}>
    <div className="card-title"><h2>Replication path</h2>
      <div className="flow-tools">
        <span className={matched?'synced':'warning'}><Icon name={matched?'check':'latency'}/>{matched?'All checkpoints match':'Delivery pending'}</span>
        <Action variant="icon" icon={expanded?'shrink':'expand'} aria-pressed={expanded} aria-label="Expand replication path" title={expanded?'Collapse diagram':'Expand diagram'} onClick={()=>setExpanded(!expanded)}/>
      </div>
    </div>
    <div className="group-flow">
      <h3>Sources</h3><h3>Durable queue</h3><h3>Destinations</h3>
      <Connections routes={routes} side="source" change={change} busy={busy} runDemo={runDemo}/>
      <button className="group-queue" aria-expanded={details} onClick={()=>setDetails(!details)}>
        <StageIcon stage="queue"/>
        <strong>SQLite</strong>
        <small>{pending(routes).toLocaleString()} pending · {bytes.toLocaleString()} B</small>
        <Icon name="info"/>
      </button>
      <Connections routes={routes} side="destination" change={change} busy={busy}/>
    </div>
    {details && <div className="explanation">Each route has its own queue. Pausing a destination keeps its changes on disk until delivery resumes. Pausing a source stops new capture while already queued changes can still be delivered.</div>}
    {held && <div className="explanation">Capture continues for paused destinations. Resume delivery to drain their queues.</div>}
  </section>
}

function routeName(route:Route) {
  return label(route,'source')+' → '+label(route,'destination')
}

export function GroupView({routes,view,change,busy,open,recover,runDemo}: {
  runDemo:RunDemo
  routes:Route[]; view:string; change:(cmd:Command)=>void; busy:boolean; open:()=>void; recover:(route:string)=>void
}) {
  const [selected,setSelected] = useState(routes[0].route)
  const current = routes.find(r=>r.route===selected) ?? routes[0]
  const [all,setAll] = useState(routes.length===1)
  const [filter,setFilter] = useState('All routes')
  const select = <label className="route-select">Route
    <select value={current.route} onChange={e=>setSelected(e.target.value)}>
      {routes.map(r=><option key={r.route} value={r.route}>{routeName(r)}</option>)}
    </select>
  </label>
  if(view==='Activity log')return <>{select}<ActivityLog status={current} key={current.route}/></>
  if(view==='Configuration')return <>{select}<Configuration status={current}/></>
  const visible = routes.filter(r=>{
    if(filter==='Pending')return !!r.progress?.pending
    if(filter==='Paused')return !r.capture_running || !r.delivery_running
    return true
  })
  return <>
    <Summary routes={routes}/>
    <Flow routes={routes} change={change} busy={busy} runDemo={runDemo}/>
    {routes.some(r=>r.alert) && routes.filter(r=>r.alert).map(r=><div className="notice" role="alert" key={r.route}>
      {routeName(r)} · {r.alert}
      {r.recoverable && <Action icon="restore" busy={busy} onClick={()=>recover(r.route)}>Rebuild into separate targets</Action>}
    </div>)}
    <section className="card route-list">
      <div className="card-title"><h2>Route checkpoints</h2><select aria-label="Filter routes" value={filter} onChange={e=>setFilter(e.target.value)}>
        <option>All routes</option><option>Pending</option><option>Paused</option>
      </select></div>
      <div className="route-scroll">
        <table>
          <thead><tr><th>Route</th><th>Capture LSN</th><th>Delivery LSN</th><th>Pending</th><th>Delivery</th></tr></thead>
          <tbody>{visible.map(r=><tr key={r.route} className={all && r.route===current.route?'selected-route':''}>
            <td><button aria-expanded={all && r.route===current.route} onClick={()=>{setSelected(r.route);setAll(!all||current.route!==r.route)}}>
              {label(r,'source')} <Icon name="forward"/> {label(r,'destination')}
            </button></td>
            <td data-label="Capture LSN"><code>{r.progress?.capture || '—'}</code></td>
            <td data-label="Delivery LSN"><code>{r.progress?.delivery || '—'}</code></td>
            <td data-label="Pending" className={r.progress?.pending?'warning':''}>{r.progress?.pending ?? 0}</td>
            <td><span className={'delivery '+(r.delivery_running&&r.health?.destination==='connected'?'synced':'warning')}><i className="dot"/>{!r.delivery_running?'Paused':r.health?.destination==='connected'?'Connected':r.health?.destination?.includes('retry')?'Retrying':'Connecting'}</span></td>
          </tr>)}</tbody>
        </table>
        {!visible.length && <p className="empty">No {filter.toLowerCase()} routes</p>}
      </div>
    </section>
    <div className="headline"><h2>{routeName(current)}</h2>
      <Action variant="quiet" icon="activity" aria-expanded={all} onClick={()=>setAll(!all)}>{all?'Hide route details':'Show route details'}</Action>
    </div>
    {all && <><Metrics key={current.route} status={current}/><ActivityLog status={current} compact open={open}/></>}
  </>
}
