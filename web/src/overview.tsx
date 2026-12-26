import { useState } from 'react'
import { Icon, StageIcon } from './icons'
import { Action } from './button'

export type Status = {
  source: string
  destination: string
  running: boolean
  config?: {
    tables: string[]
    kind?: string
    mappings?: Record<string, {target?:string; rename?:Record<string,string>; convert?:Record<string,string>; omit?:string[]}>
    in_stock: boolean
    hide_email?: boolean
  }
  progress?: { capture: string; delivery: string; pending: number; delivered: number; bytes: number; latency_ms: number }
  health?: Record<string, string>
  wal_bytes?: number
  wal_status?: string
  alert?: string
  recoverable?: boolean
  failures: number
  recent?: string[]
  server_time?: number
  throughput?: {at:number;rows:number}[]
}

export function state(s: Status) {
  if (!s.config) return 'Unconfigured'
  if (!s.running) return 'Paused'
  if (s.alert || Object.values(s.health ?? {}).some(v=>v.includes('retry'))) return 'Attention'
  if (s.health?.source !== 'streaming' || s.health?.destination !== 'connected') return 'Starting'
  return 'Running'
}

const number = (v:number) => v.toLocaleString('en-US')
const size = (bytes:number) => bytes >= 1048576 ? (bytes/1048576).toFixed(1)+' MiB' : bytes >= 1024 ? (bytes/1024).toFixed(1)+' KiB' : bytes+' B'
const label = (endpoint:string) => endpoint.split(' / ').at(-1)
const kind = (s:Status) => ({redis:'Redis',elasticsearch:'Elasticsearch'}[s.config?.kind ?? ''] || 'PostgreSQL')

function Flow({status:s}:{status:Status}) {
  const [selected,setSelected]=useState<'source'|'queue'|'destination'|null>(null)
  const p=s.progress!
  const caughtUp=p.capture && p.capture===p.delivery && !p.pending
  const details = {
    source: 'PostgreSQL streams committed changes from the replication slot. The capture LSN advances after SQLite saves the batch.',
    queue: 'SQLite holds whole transactions in order. If delivery stops, pending changes survive a restart.',
    destination: kind(s)==='PostgreSQL'
      ? 'PostgreSQL commits the row changes and a delivery marker together. A retry skips a batch with an existing marker.'
      : kind(s)==='Redis'
        ? 'Redis groups the writes in a transaction. Each row uses a stable key derived from its primary key.'
        : 'Elasticsearch applies documents individually. Stable document IDs let a retry replay a partially delivered batch.'
  }
  const nodes = [
    {stage:'source',title:'Source · PostgreSQL',value:label(s.source),sub:s.source.split(' / ')[0]},
    {stage:'queue',title:'Queue · SQLite',value:number(p.pending)+' pending',sub:size(p.bytes)+' buffered'},
    {stage:'destination',title:'Destination · '+kind(s),value:kind(s)==='PostgreSQL'?label(s.destination):kind(s),
      sub:kind(s)==='PostgreSQL'?s.destination.split(' / ')[0]:s.health?.destination}
  ] as const
  return <section className="card flow">
    <div className="card-title"><h2>Replication path</h2>
      <span className="muted">{s.config!.tables.length} {s.config!.tables.length===1?'table':'tables'}</span>
    </div>
    <div className="nodes">
      {nodes.map(({stage,title,value,sub},i)=><div key={stage} className="stage">
        {i>0 && <span className={'link '+(state(s)==='Running'?'live':'')} aria-hidden="true"><i/><Icon name="forward"/></span>}
        <button className={'node '+stage} aria-expanded={selected===stage} aria-controls="stage-description"
          onClick={()=>setSelected(selected===stage?null:stage)}>
          <StageIcon stage={stage}/>
          <span className="node-copy"><small>{title}</small><strong>{value}</strong><span className="muted">{sub}</span></span>
          <Icon name="info"/>
        </button>
      </div>)}
    </div>
    <div id="stage-description" hidden={!selected} aria-live="polite">
      {selected && <div className="explanation">
        <span>{details[selected]}</span>
        <Action variant="icon" icon="close" aria-label="Close stage details" onClick={()=>setSelected(null)}/>
      </div>}
    </div>
    <div className="positions">
      <div>Capture LSN <code>{p.capture || '—'}</code></div>
      <div>Delivery LSN <code>{p.delivery || '—'}</code></div>
      <div className={caughtUp?'synced':'muted'}><Icon name={caughtUp?'check':'latency'}/>{caughtUp?'Checkpoints match':'Awaiting delivery'}</div>
    </div>
  </section>
}

function Throughput({status:s}:{status:Status}) {
  const [minutes,setMinutes]=useState(5)
  const end=Math.floor((s.server_time ?? Date.now()/1000)/5)*5
  const step=minutes===5?5:minutes===15?15:60
  const count=minutes*60/step
  const bins=Array<number>(count).fill(0)
  for(const item of s.throughput??[]){
    const i=count-1-Math.floor((end-item.at)/step)
    if(i>=0 && i<count) bins[i]+=item.rows
  }
  const peak=Math.max(1,...bins)
  const total=bins.reduce((sum,n)=>sum+n,0)
  const stamp=(i:number)=>new Date((end-(count-1-i)*step)*1000).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',second:minutes===5?'2-digit':undefined})
  return <section className="card chart">
    <div className="card-title"><h2>Delivery throughput</h2>
      <div className="range">{[5,15,60].map(n=><button aria-pressed={minutes===n} key={n} onClick={()=>setMinutes(n)}>{n===60?'1h':n+'m'}</button>)}</div>
    </div>
    <div className="chart-label"><strong>{number(total)}</strong> rows delivered <span>·</span> {step}s intervals</div>
    <div className="plot" aria-label={total?number(total)+' rows delivered':'No deliveries during this period'}>
      <div className="axis"><span>{total?peak:''}</span><span>{total?peak/2:''}</span><span>0</span></div>
      <div className="bars">
        {bins.map((n,i)=><div className="bar" key={i} title={stamp(i)+' · '+n+' rows'}><i style={{height:(n/peak*100)+'%'}}/></div>)}
        {!total && <span className="idle">{s.throughput?'No deliveries in this period':'Waiting for metrics'}</span>}
      </div>
    </div>
    <div className="times"><span>{stamp(0)}</span><span>{stamp(Math.floor(count/2))}</span><span>Now</span></div>
  </section>
}

export function Overview({status:s}:{status:Status}) {
  const p=s.progress!
  const metrics=[
    {name:'Rows delivered',value:number(p.delivered),icon:'delivered',color:'purple'},
    {name:'Last delivery latency',value:p.delivery?number(p.latency_ms)+' ms':'—',icon:'latency',color:'blue'},
    {name:'Retained WAL',value:size(s.wal_bytes??0),icon:'wal',color:'cyan'},
    {name:'Retries',value:number(s.failures),icon:'retry',color:'amber'}
  ] as const
  return <>
    <Flow status={s}/>
    <section className="metrics">{metrics.map(({name,value,icon,color})=><div key={name} className="card metric">
      <span className={'tile '+color}><Icon name={icon}/></span><div><small>{name}</small><strong>{value}</strong></div>
    </div>)}</section>
    <Throughput status={s}/>
  </>
}

export function ActivityLog({status,compact,open}:{status:Status;compact?:boolean;open?:()=>void}) {
  const [filter,setFilter]=useState('')
  const lines=(status.recent??[]).slice().reverse().filter(line=>line.toLowerCase().includes(filter.toLowerCase()))
  return <section className="card log">
    <div className="card-title">
      <h2>{compact?'Recent activity':'Activity log'}</h2>
      {compact?<Action variant="quiet" onClick={open}>View activity <Icon name="forward"/></Action>:
        <label className="search"><Icon name="search"/><input type="search" aria-label="Filter activity" placeholder="Filter activity" value={filter} onChange={e=>setFilter(e.target.value)}/></label>}
    </div>
    <div className="entries">
      {lines.slice(0,compact?4:50).map((line,i)=>{
        const message=line.slice(21)
        const failed=/retry|error|failed/i.test(message)
        const delivered=message.startsWith('Delivered')
        return <div className="entry" key={line+i}>
          <span className={failed?'warning':delivered?'synced':'muted'}><Icon name={failed?'alert':delivered?'check':'activity'}/></span>
          <span>{message}</span><time>{line.slice(0,19)}</time>
        </div>
      })}
      {!lines.length && <p className="empty">{filter?'No matching activity':'No activity yet'}</p>}
    </div>
  </section>
}

export function Configuration({status:s}:{status:Status}){
  const config=s.config!
  return <section className="card config">
    <div className="card-title"><h2>Table mappings</h2></div>
    <div className="mapping"><small>Source</small><small>Destination</small><small>Transformations</small></div>
    {config.tables.map(table=>{
      const rule=config.mappings?.[table]
      const changes=[
        ...Object.entries(rule?.rename??{}).map(([a,b])=>a+' → '+b),
        ...Object.entries(rule?.convert??{}).map(([a,b])=>a+' as '+b),
        ...(rule?.omit??[]).map(v=>'Omit '+v)
      ]
      if(table==='products' && config.in_stock)changes.push('Stock > 0')
      if(table==='customers' && config.hide_email)changes.push('Omit email')
      return <div key={table} className="mapping"><code>{table}</code><code>{rule?.target||table}</code><span>{changes.join(' · ')||'None'}</span></div>
    })}
  </section>
}
