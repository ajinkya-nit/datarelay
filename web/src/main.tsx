import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

type Config = { tables: string[]; in_stock: boolean; hide_email?: boolean }
type Status = {
  source: string
  destination: string
  running: boolean
  config?: Config
  progress?: { capture: string; delivery: string; pending: number; delivered: number; bytes: number; latency_ms: number }
  health?: Record<string, string>
  failures: number
  recent?: string[]
}

function Dashboard() {
  const [status, setStatus] = useState<Status>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tables, setTables] = useState(['products', 'orders', 'customers'])
  const [stock, setStock] = useState(false)
  const [hideEmail, setHideEmail] = useState(false)
  const [rate, setRate] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let previous: { count: number; at: number } | undefined
    let timer: number
    async function refresh() {
      try {
        const response = await fetch('/api/pipeline', { signal: controller.signal })
        if (!response.ok) throw Error('Could not read pipeline status')
        const data: Status = await response.json()
        const now = performance.now()
        const count = data.progress?.delivered ?? 0
        if (previous) setRate(Math.max(0, (count - previous.count) * 1000 / (now - previous.at)))
        previous = { count, at: now }
        setStatus(data)
        setError('')
      } catch {
        if (!controller.signal.aborted) setError('Dashboard disconnected. Retrying…')
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 1500)
    }
    refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [])

  async function change(action: string) {
    setBusy(true)
    try {
      const response = await fetch('/api/pipeline/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tables, in_stock: stock && tables.includes('products'), hide_email: hideEmail && tables.includes('customers') })
      })
      if (!response.ok) throw Error(await response.text())
      setStatus(await (await fetch('/api/pipeline')).json())
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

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
      {status?.config && <button disabled={busy} onClick={() => change(status.running ? 'pause' : 'start')}>
        {status.running ? 'Pause pipeline' : 'Resume pipeline'}
      </button>}
    </header>
    {error && <p role="alert" className="mt-4 text-orange-300">{error}</p>}
    {!status && !error && <p className="py-6">Connecting…</p>}
    {status && <>
      <section className="grid gap-5 py-8 md:grid-cols-2">
        {(['source','destination'] as const).map(side => <div key={side}>
          <h2>{side}</h2>
          <p className="mt-2 text-lg font-semibold">{status[side]}</p>
          {status.config && <p className="mt-2 break-words text-sm text-teal-200">
            {status.running ? status.health?.[side] ?? 'Starting' : 'Paused'}
          </p>}
        </div>)}
      </section>
      {!status.config ? <section className="panel">
        <h2>Tables to synchronize</h2>
        <div className="my-5 flex flex-wrap gap-5">
          {['products','orders','customers'].map(t => <label key={t}><input type="checkbox" checked={tables.includes(t)}
            onChange={e => setTables(e.target.checked ? [...tables,t] : tables.filter(v => v !== t))}/> {t}</label>)}
        </div>
        {tables.includes('products') && <label className="mb-5 block"><input type="checkbox" checked={stock}
          onChange={e => setStock(e.target.checked)}/> Only products with positive stock</label>}
        {tables.includes('customers') && <label className="mb-5 block"><input type="checkbox" checked={hideEmail}
          onChange={e => setHideEmail(e.target.checked)}/> Omit customer email from delivery</label>}
        <button disabled={!tables.length || busy} onClick={() => change('create')}>Create and start pipeline</button>
      </section> : <>
        <p className="mb-5 text-sm text-slate-300">{status.config.tables.join(' · ')} {status.config.in_stock && ' · In stock only'} {status.config.hide_email && ' · Email omitted'}</p>
        <section className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {metrics.map(([label,value]) => <div key={label} className="panel">
            <h2>{label}</h2><p className="mt-3 text-xl font-semibold tabular-nums">{value}</p>
          </div>)}
        </section>
        <section className="panel my-5 grid gap-5 md:grid-cols-3">
          <div><h2>Capture position</h2><code>{p?.capture || '—'}</code></div>
          <div><h2>Delivery position</h2><code>{p?.delivery || '—'}</code></div>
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
