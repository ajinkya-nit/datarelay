import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import {Create} from './create'

type Config = { tables: string[]; in_stock: boolean; hide_email?: boolean }
type Status = {
  source: string
  destination: string
  running: boolean
  config?: Config
  progress?: { capture: string; delivery: string; pending: number; delivered: number; bytes: number; latency_ms: number }
  health?: Record<string, string>
  wal_bytes?: number
  wal_status?:string
  alert?:string
  recoverable?:boolean
  failures: number
  recent?: string[]
}

function Dashboard() {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [token,setToken]=useState(sessionStorage.getItem('relay-token') || '')
  const [name,setName]=useState('default')
  const [names,setNames]=useState<string[]>([])
  const [creating,setCreating]=useState(false)
  const [loginError,setLoginError]=useState('')
  const path='/api/pipelines/'+name
  async function request(url:string,body?:unknown){
    const response=await fetch(url,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
    if(response.status===401){
      sessionStorage.removeItem('relay-token')
      setToken('')
      setLoginError('Check your dashboard token.')
    }
    if(!response.ok)throw Error(await response.text())
    return response
  }
  const [rate, setRate] = useState(0)

  useEffect(() => {
    if(!token)return
    const controller = new AbortController()
    let previous: { count: number; at: number } | undefined
    let timer: number
    async function refresh() {
      try {
        const response = await request(path)
        const list=await (await request('/api/pipelines')).json()
        if(controller.signal.aborted)return
        setNames(list)
        if (!response.ok) throw Error('Could not read pipeline status')
        const data: Status = await response.json()
        const now = performance.now()
        const count = data.progress?.delivered ?? 0
        if (previous) setRate(Math.max(0, (count - previous.count) * 1000 / (now - previous.at)))
        previous = { count, at: now }
        setStatus(data)
        setError(old=>old.startsWith('Dashboard disconnected')?'':old)
      } catch {
        if (!controller.signal.aborted) setError('Dashboard disconnected. Retrying…')
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 1500)
    }
    refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [token,name])

  async function change(action: string) {
    setBusy(true)
    try {
      setError('')
      const response=await request(path+'/'+action,{})
      if(action==='recover'){
        const next=await response.json()
        setName(next.name)
        setStatus(undefined)
        return
      }
      setStatus(await (await request(path)).json())
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  if(!token)return <main className="mx-auto max-w-md px-5 py-20">
    <form className="panel space-y-5" onSubmit={e=>{
      e.preventDefault()
      const value=String(new FormData(e.currentTarget).get('token')).trim()
      sessionStorage.setItem('relay-token',value)
      setToken(value)
    }}>
      <h1 className="text-2xl font-bold">DataRelay</h1>
      <label>Dashboard token<input name="token" type="password" required autoComplete="off"/></label>
      <p className="text-sm text-slate-400">Use the token in state/dashboard.token or your configured DATARELAY_TOKEN.</p>
      {loginError && <p role="alert">{loginError}</p>}
      <button>Sign in</button>
    </form>
  </main>
  const p = status?.progress
  const metrics = p ? [
    ['Rows delivered', p.delivered.toLocaleString()],
    ['Pending rows', p.pending.toLocaleString()],
    ['Rows / second', rate.toFixed(1)],
    ['Last delivery', p.delivery ? p.latency_ms + ' ms' : '—'],
    ['Retries', status?.failures]
  ] : []
  return <main className="mx-auto max-w-5xl px-5 py-10 md:py-16">
    <header className="flex items-center justify-between gap-3 border-b border-slate-700 pb-5">
      <h1 className="text-2xl font-bold tracking-tight">Data<span className="text-teal-300">Relay</span></h1>
      <div className="flex flex-wrap items-center gap-3">
      <select aria-label="Pipeline" value={name} onChange={e=>{setStatus(undefined);setName(e.target.value);setCreating(false);setError('')}}>
        {names.map(n=><option key={n}>{n}</option>)}
      </select>
      <button onClick={()=>setCreating(!creating)}>{creating?'Back':'New pipeline'}</button>
      <button onClick={()=>{sessionStorage.removeItem('relay-token');setToken('');setStatus(undefined)}}>Sign out</button>
      </div>
      {!creating && status?.config && <button disabled={busy} onClick={() => change(status.running ? 'pause' : 'start')}>
        {status.running ? 'Pause pipeline' : 'Resume pipeline'}
      </button>}
    </header>
    {error && <p role="alert" className="mt-4 text-orange-300">{error}</p>}
    {!status && !error && <p className="py-6">Connecting…</p>}
    {creating && <Create request={request} created={n=>{setName(n);setStatus(undefined);setCreating(false)}} cancel={()=>setCreating(false)}/>}
    {!creating && status && <>
      {status.alert && <p role="alert" className="mt-4 text-orange-300">{status.alert}</p>}
      {status.recoverable && <button disabled={busy} onClick={()=>change('recover')}>Rebuild into separate targets</button>}
      <section className="grid gap-5 py-8 md:grid-cols-2">
        {(['source','destination'] as const).map(side => <div key={side}>
          <h2>{side}</h2>
          <p className="mt-2 text-lg font-semibold">{status[side]}</p>
          {status.config && <p className="mt-2 break-words text-sm text-teal-200">
            {status.running ? status.health?.[side] ?? 'Starting' : 'Paused'}
          </p>}
        </div>)}
      </section>
      {!status.config ? <button onClick={()=>setCreating(true)}>Configure a pipeline</button> : <>
        <p className="mb-5 text-sm text-slate-300">{status.config.tables.join(' · ')} {status.config.in_stock && ' · In stock only'} {status.config.hide_email && ' · Email omitted'}</p>
        <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {metrics.map(([label,value]) => <div key={label} className="panel">
            <h2>{label}</h2><p className="mt-3 text-xl font-semibold tabular-nums">{value}</p>
          </div>)}
        </section>
        <section className="panel my-5 grid gap-5 md:grid-cols-4">
          <div><h2>Capture position</h2><code>{p?.capture || '—'}</code></div>
          <div><h2>Delivery position</h2><code>{p?.delivery || '—'}</code></div>
          <div><h2>Retained WAL</h2><code>{((status.wal_bytes??0)/1048576).toFixed(1)} MiB · {status.wal_status || "—"}</code></div>
          <div><h2>Queued data</h2><code>{((p?.bytes ?? 0)/1024).toFixed(1)} KiB</code></div>
        </section>
        <section className="panel">
          <h2>Recent activity</h2>
          <ol className="mt-3 divide-y divide-slate-700">
            {status.recent?.slice().reverse().map((line,i) => <li key={i} className="break-words py-2 font-mono text-sm text-slate-300">{line}</li>)}
          </ol>
        </section>
      </>}
    </>}
  </main>
}

createRoot(document.getElementById('root')!).render(<Dashboard />)
