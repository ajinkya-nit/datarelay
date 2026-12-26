import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, ArrowRight, ChevronRight, Database, LayoutDashboard, LogOut, Menu, Pause, Play, Plus, RefreshCw, Settings2, X } from 'lucide-react'
import '@fontsource-variable/inter/wght.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './style.css'
import { Create } from './create'
import { ActivityLog, Configuration, Overview, state, type Status } from './overview'

const views = [
  {name:'Overview',icon:LayoutDashboard},
  {name:'Activity log',icon:Activity},
  {name:'Configuration',icon:Settings2}
]

function Brand() {
  return <div className="brand"><span className="mark"><i/><i/><i/></span>DataRelay</div>
}

function Login({signIn,error}:{signIn:(key:string)=>void;error:string}) {
  return <main className="login">
    <form className="card" onSubmit={e=>{
      e.preventDefault()
      signIn(String(new FormData(e.currentTarget).get('token')).trim())
    }}>
      <Brand/>
      <h1>Sign in</h1>
      <label>Dashboard token<input name="token" type="password" required autoComplete="off" autoFocus/></label>
      <p className="muted">Use the token from <code>state/dashboard.token</code> or your configured <code>DATARELAY_TOKEN</code>.</p>
      {error && <p role="alert" className="warning">{error}</p>}
      <button className="primary">Sign in <ArrowRight/></button>
    </form>
  </main>
}

function Dashboard() {
  const [token,setToken]=useState(sessionStorage.getItem('relay-token') || '')
  const [name,setName]=useState('default')
  const [names,setNames]=useState<string[]>([])
  const [status,setStatus]=useState<Status>()
  const [view,setView]=useState('Overview')
  const [menu,setMenu]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [connection,setConnection]=useState('')
  const [loginError,setLoginError]=useState('')
  const [updated,setUpdated]=useState('')
  const [refresh,setRefresh]=useState(0)
  const path='/api/pipelines/'+name

  function signOut(message='') {
    sessionStorage.removeItem('relay-token')
    setToken('')
    setStatus(undefined)
    setLoginError(message)
    setMenu(false)
  }

  async function request(url:string,body?:unknown,signal?:AbortSignal) {
    const response=await fetch(url,{signal,method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    if(response.status===401)signOut('Check your dashboard token.')
    if(!response.ok)throw Error(await response.text())
    return response
  }

  useEffect(()=>{
    if(!token)return
    const controller=new AbortController()
    let timer:number
    async function poll(){
      try{
        const [current,list]=await Promise.all([request(path,undefined,controller.signal),request('/api/pipelines',undefined,controller.signal)])
        const [data,items]=await Promise.all([current.json(),list.json()])
        if(controller.signal.aborted)return
        setStatus(data)
        setNames(items)
        setUpdated(new Date().toLocaleTimeString('en-GB'))
        setConnection('')
      }catch{
        if(!controller.signal.aborted)setConnection('Connection lost. Retrying…')
      }
      if(!controller.signal.aborted)timer=window.setTimeout(poll,1500)
    }
    poll()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[token,name,refresh])

  function select(next:string){
    setMenu(false)
    setView('Overview')
    setError('')
    if(next!==name){setName(next);setStatus(undefined);setUpdated('')}
  }

  async function change(action:string){
    setBusy(true)
    setError('')
    try{
      const response=await request(path+'/'+action,{})
      if(action==='recover')select((await response.json()).name)
      setRefresh(n=>n+1)
    }catch(e){setError(String(e))}
    finally{setBusy(false)}
  }

  if(!token)return <Login error={loginError} signIn={key=>{
    sessionStorage.setItem('relay-token',key)
    setToken(key)
    setError('')
  }}/>
  const creating=view==='New pipeline'
  const health=status?state(status):'Loading'
  const go=(page:string)=>{setView(page);setMenu(false);setError('')}
  return <div className="shell">
    {menu && <button aria-label="Close navigation" className="backdrop" onClick={()=>setMenu(false)}/>}
    <aside className={menu?'open':''}>
      <Brand/>
      <nav aria-label="Pipeline views">
        {views.map(({name:page,icon:Icon})=><button key={page} aria-current={view===page?'page':undefined}
          disabled={!status?.config} onClick={()=>go(page)}><Icon/>{page}</button>)}
      </nav>
      <div className="rail-title">Pipelines<button aria-label="Add pipeline" onClick={()=>go('New pipeline')}><Plus/></button></div>
      <nav aria-label="Pipelines">
        {names.map(n=><button key={n} aria-current={n===name&&!creating?'true':undefined} onClick={()=>select(n)}>
          <Database/><span>{n}</span>{n===name&&!creating&&<ChevronRight/>}
        </button>)}
      </nav>
      <footer><button onClick={()=>signOut()}><LogOut/>Sign out</button></footer>
    </aside>
    <div className="workspace">
      <header>
        <button className="mobile" aria-label="Open navigation" onClick={()=>setMenu(true)}><Menu/></button>
        <div className="crumb">Pipelines <ChevronRight/> <strong>{creating?view:name}</strong></div>
        <div className="actions">
          {updated && <span className="updated">Updated {updated}</span>}
          <button className="icon-button" aria-label="Refresh" onClick={()=>setRefresh(n=>n+1)}><RefreshCw/></button>
          {creating?<button onClick={()=>go('Overview')}><X/>Close</button>:<button className="primary" onClick={()=>go('New pipeline')}><Plus/>New pipeline</button>}
        </div>
      </header>
      <main>
        {(connection||error) && <div role="alert" className="notice">{connection||error}</div>}
        {creating?<Create request={request} created={select} cancel={()=>go('Overview')}/>:
        !status?<p className="empty">Loading pipeline…</p>:<>
          <div className="headline">
            <div className="heading"><h1>{name}</h1><span className={'badge '+health.toLowerCase()}>{health}</span></div>
            {status.config && <button disabled={busy||!!connection} onClick={()=>change(status.running?'pause':'start')}>
              {status.running?<Pause/>:<Play/>}{status.running?'Pause pipeline':'Resume pipeline'}
            </button>}
          </div>
          {status.alert && <div role="alert" className="notice">{status.alert}
            {status.recoverable && <button disabled={busy} onClick={()=>change('recover')}>Rebuild into separate targets</button>}
          </div>}
          {!status.config?<button className="primary" onClick={()=>go('New pipeline')}>Configure a pipeline</button>:
            view==='Configuration'?<Configuration status={status}/>:
            view==='Activity log'?<ActivityLog key={name} status={status}/>:<>
              <Overview key={name} status={status}/>
              <ActivityLog status={status} compact open={()=>go('Activity log')}/>
            </>}
        </>}
      </main>
    </div>
  </div>
}

createRoot(document.getElementById('root')!).render(<Dashboard />)
