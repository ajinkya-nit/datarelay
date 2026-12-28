import { useState } from 'react'
import { Icon } from './icons'
import { Action } from './button'

export type Status = {
  source: string
  destination: string
  running: boolean
  config?: {
    source_ref?: string
    destination_ref?: string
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
function Throughput({status:s}:{status:Status}) {
  const [minutes,setMinutes]=useState(5)
  const [selected,setSelected]=useState<number>()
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
  const index=selected===undefined?-1:count-1-Math.floor((end-selected)/step)
  const inspect=(i:number)=>setSelected(end-(count-1-i)*step)
  const reading=(i:number)=>stamp(i)+' · '+number(bins[i])+' rows'
  return <section className="card chart">
    <div className="card-title"><h2>Delivery throughput</h2>
      <div className="range">{[5,15,60].map(n=><button aria-pressed={minutes===n} key={n} onClick={()=>{setMinutes(n);setSelected(undefined)}}>{n===60?'1h':n+'m'}</button>)}</div>
    </div>
    <div className="chart-label"><strong>{number(total)}</strong> rows delivered <span>·</span> {step}s intervals</div>
    <div className="plot" aria-label={total?number(total)+' rows delivered':'No deliveries during this period'}>
      <div className="axis"><span>{total?peak:''}</span><span>{total?peak/2:''}</span><span>0</span></div>
      <div className="bars" onPointerLeave={e=>{if(e.pointerType==='mouse')setSelected(undefined)}}>
        {bins.map((n,i)=><div className={'bar '+(index===i?'selected':'')} key={i}><i style={{height:(n/peak*100)+'%'}}/></div>)}
        {total>0 && <input className="chart-inspector" type="range" min={0} max={count-1}
          aria-label="Inspect delivery interval" aria-valuetext={reading(index>=0?index:count-1)}
          value={index>=0?index:count-1} onChange={e=>inspect(Number(e.target.value))}
          onFocus={()=>inspect(index>=0?index:count-1)} onBlur={()=>setSelected(undefined)}
          onPointerMove={e=>{
            const rect=e.currentTarget.getBoundingClientRect()
            inspect(Math.max(0,Math.min(count-1,Math.floor((e.clientX-rect.left)/rect.width*count))))
          }}/>}
        {total>0 && index>=0 && <span className="chart-reading" style={{left:'clamp(85px, '+((index+.5)*100/count)+'%, 100% - 85px)'}}>
          {reading(index)}
        </span>}
        {!total && <span className="idle">{s.throughput?'No deliveries in this period':'Waiting for metrics'}</span>}
      </div>
    </div>
    <div className="times"><span>{stamp(0)}</span><span>{stamp(Math.floor(count/2))}</span><span>Now</span></div>
  </section>
}

export function Metrics({status:s}:{status:Status}) {
  const p=s.progress!
  const [metric,setMetric]=useState<string>()
  const metrics=[
    {name:'Rows delivered',value:number(p.delivered),icon:'delivered',color:'purple',detail:'Total row changes delivered by this pipeline, including the initial copy. Updating the same row twice counts as two changes.'},
    {name:'Last delivery latency',value:p.delivery?number(p.latency_ms)+' ms':'—',icon:'latency',color:'blue',detail:'Time from the last source commit to the delivery checkpoint. An outage increases this time because changes wait in the queue.'},
    {name:'Retained WAL',value:size(s.wal_bytes??0),icon:'wal',color:'cyan',detail:'PostgreSQL keeps part of its write-ahead log for this replication slot. A paused source can retain more log data even with an empty SQLite queue.'},
    {name:'Retries',value:number(s.failures),icon:'retry',color:'amber',detail:'Failed capture or delivery attempts since the server started. Open Activity log and search for “retry” to see the cause.'}
  ] as const
  return <>
    <section className="metrics">{metrics.map(({name,value,icon,color})=><button key={name} className="card metric"
      aria-expanded={metric===name} aria-controls="metric-detail" onClick={()=>setMetric(metric===name?undefined:name)}>
      <span className={'tile '+color}><Icon name={icon}/></span><div><small>{name}</small><strong>{value}</strong></div>
      <Icon name="info"/>
    </button>)}</section>
    <div id="metric-detail" hidden={!metric} aria-live="polite">
      {metric && <div className="explanation"><span><strong>{metric}</strong> · {metrics.find(m=>m.name===metric)?.detail}</span>
        <Action icon="close" variant="icon" aria-label="Close metric details" onClick={()=>setMetric(undefined)}/>
      </div>}
    </div>
    <Throughput status={s}/>
  </>
}

export function ActivityLog({status,compact,open}:{status:Status;compact?:boolean;open?:()=>void}) {
  const [filter,setFilter]=useState('')
  const lines=(status.recent??[]).slice().reverse().filter(line=>line.toLowerCase().includes(filter.toLowerCase()))
  return <section className="card log">
    <div className="card-title">
      <h2>{compact?'Recent activity':'Route events'}</h2>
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
