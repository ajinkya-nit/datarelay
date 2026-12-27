import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Icon, StageIcon } from './icons'
import { Action } from './button'
import { Walkthrough } from './walkthrough'
import '@fontsource-variable/inter/wght.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './style.css'
import { Create } from './create'
import { Connections } from './connections'
import { JoinedViews } from './joins'
import { type Status } from './overview'
import { GroupView, groupState, type Route, type Command } from './group'
import { Simulation } from './simulation'
import { DemoDefaults } from './demoQuery'
import { Site } from './site'
import './site.css'

const views = [
  {name:'Overview',icon:'overview'},
  {name:'Activity log',icon:'activity'},
  {name:'Connections',icon:'pipeline'},
  {name:'Joined views',icon:'join'},
  {name:'Configuration',icon:'settings'}
] as const

function Brand() {
  return <div className="brand"><img src="/relay.svg?v=2" alt="" width="36" height="36"/>DataRelay</div>
}

function Login({signIn,error}:{signIn:(key:string)=>void;error:string}) {
  return <main className="login">
    <form className="card" onSubmit={e=>{
      e.preventDefault()
      signIn(String(new FormData(e.currentTarget).get('token')).trim())
    }}>
      <Brand/>
      <div className="login-flow" aria-hidden="true">
        <StageIcon stage="source"/><i/><StageIcon stage="queue"/><i/><StageIcon stage="destination"/>
      </div>
      <h1>Sign in to your workspace</h1>
      <label>Dashboard token<input name="token" type="password" required autoComplete="off" autoFocus/></label>
      <p className="muted">Use the token from <code>state/dashboard.token</code> or your configured <code>DATARELAY_TOKEN</code>.</p>
      {error && <p role="alert" className="warning">{error}</p>}
      <Action variant="primary" type="submit">Sign in <Icon name="forward"/></Action>
      <Walkthrough/>
      <a className="back-link" href="#home">Back to DataRelay</a>
    </form>
  </main>
}

function Dashboard({demo,reset}:{demo?:Simulation; reset:()=>void}) {
  const [token,setToken]=useState(()=>demo?'':sessionStorage.getItem('relay-token') || '')
  const [name,setName]=useState(demo?'commerce':'default')
  const [automatic,setAutomatic]=useState(demo?.automatic??true)
  const [names,setNames]=useState<string[]>([])
  const [routes,setRoutes]=useState<Route[]>([])
  const status:Status|undefined=routes[0]
  const [view,setView]=useState('Overview')
  const [initialSource,setInitialSource]=useState('default')
  const [menu,setMenu]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [connection,setConnection]=useState('')
  const [loginError,setLoginError]=useState('')
  const [updated,setUpdated]=useState('')
  const [refresh,setRefresh]=useState(0)

  function signOut(message='') {
    sessionStorage.removeItem('relay-token')
    setToken('')
    setRoutes([])
    setLoginError(message)
    setMenu(false)
  }

  async function request(url:string,body?:unknown,signal?:AbortSignal) {
    if(demo)return Response.json(demo.request(url,body))
    const response=await fetch(url,{signal,method:body?'POST':'GET',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined})
    if(response.status===401)signOut('Check your dashboard token.')
    if(!response.ok)throw Error(await response.text())
    return response
  }

  useEffect(()=>{
    if(!demo)return
    const timer=window.setInterval(()=>{
      demo.advance(automatic)
      setRefresh(n=>n+1)
    },1000)
    return ()=>window.clearInterval(timer)
  },[demo,automatic])

  useEffect(()=>{
    if(!token&&!demo)return
    const controller=new AbortController()
    let timer:number
    async function poll(){
      try{
        const list=await request('/api/groups',undefined,controller.signal)
        const items:string[]=await list.json()
        if(controller.signal.aborted)return
        if(!items.includes(name)){select(items[0]);return}
        const current=await request('/api/groups/'+name,undefined,controller.signal)
        const data:Route[]=await current.json()
        if(controller.signal.aborted)return
        setRoutes(data)
        setNames(items)
        setUpdated(new Date().toLocaleTimeString('en-GB'))
        setConnection('')
      }catch{
        if(!controller.signal.aborted)setConnection('Connection lost. Retrying…')
      }
      if(!demo&&!controller.signal.aborted)timer=window.setTimeout(poll,1500)
    }
    poll()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[token,name,refresh,demo])

  function select(next:string){
    setMenu(false)
    setView('Overview')
    setError('')
    if(next!==name){setName(next);setRoutes([]);setUpdated('')}
  }

  async function change(action:string,command?:Command,route?:string){
    setBusy(true)
    setError('')
    try{
      const target=action==='recover'?'/api/pipelines/'+(route??name):'/api/groups/'+name
      const response=await request(target+'/'+action,command??{})
      if(action==='recover')select((await response.json()).name)
      setRefresh(n=>n+1)
    }catch(e){setError(String(e))}
    finally{setBusy(false)}
  }

  if(!token&&!demo)return <Login error={loginError} signIn={key=>{
    sessionStorage.setItem('relay-token',key)
    setToken(key)
    setError('')
  }}/>
  const creating=view==='New pipeline'
  const browsing=view==='Connections'||view==='Joined views'
  const running=routes.some(r=>r.running)
  const health=status?.config?groupState(routes):'Unconfigured'
  const go=(page:string,source='default')=>{setInitialSource(source);setView(page);setMenu(false);setError('')}
  return <div className="shell">
    {menu && <button aria-label="Close navigation" className="backdrop" onClick={()=>setMenu(false)}/>}
    <aside className={menu?'open':''}>
      {demo?<a href="#home"><Brand/></a>:<Brand/>}
      <div className="rail-title">Workspace</div>
      <nav aria-label="Pipeline views">
        {views.map(({name:page,icon})=><button key={page} aria-current={view===page?'page':undefined}
          disabled={page!=='Connections' && page!=='Joined views' && !status?.config} onClick={()=>go(page)}><Icon name={icon}/>{page}</button>)}
      </nav>
      <div className="rail-title">Pipelines<button aria-label="Add pipeline" title="Add pipeline" onClick={()=>go('New pipeline')}><Icon name="add"/></button></div>
      <nav aria-label="Pipelines">
        {names.map(n=><button key={n} aria-current={n===name&&!creating&&!browsing?'true':undefined} onClick={()=>select(n)}>
          <Icon name="branch"/><span>{n}</span>{n===name && <i className={'dot '+health.toLowerCase()} aria-label={health}/>}
        </button>)}
      </nav>
      <footer><Walkthrough label={demo?'Follow a write':'Try a demo'}/>{demo?<><a href="#docs"><Icon name="info"/>Documentation</a>
        <a href="#home"><Icon name="exit"/>Exit demo</a></>:<button onClick={()=>signOut()}><Icon name="exit"/>Sign out</button>}</footer>
    </aside>
    <div className="workspace">
      <header>
        <Action className="mobile" variant="icon" icon="menu" aria-label="Open navigation" aria-expanded={menu} onClick={()=>setMenu(true)}/>
        <Brand/>
        <div className="crumb"><Icon name={creating||browsing?'overview':'branch'}/>{creating||browsing?'Workspace':'Pipelines'} <Icon name="next"/> <strong>{creating||browsing?view:name}</strong>{!creating&&!browsing&&<><Icon name="next"/>{view}</>}</div>
        <div className="actions">
          {updated && <span className="updated">{connection?'Last update':'Updated'} {updated}</span>}
          <Action variant="icon" icon="refresh" title="Refresh pipeline" aria-label="Refresh" onClick={()=>setRefresh(n=>n+1)}/>
          {creating?<Action icon="close" onClick={()=>go('Overview')}>Close</Action>:<Action variant="primary" icon="add" onClick={()=>go('New pipeline')}>New pipeline</Action>}
        </div>
      </header>
      <main>
        {demo && <div className="demo-strip">
          <a href="#home" title="Back to DataRelay"><Icon name="exit"/> Exit demo</a>
          <strong>Simulation</strong>
          <span>Pause a destination to see its queue grow.</span>
          <button role="switch" aria-checked={automatic} onClick={()=>{
            demo.automatic=!automatic
            setAutomatic(demo.automatic)
          }}>
            <i/>Auto data</button>
          <Action icon="restore" onClick={reset}>Reset demo</Action>
        </div>}
        {(connection||error) && <div role="alert" className="notice">{connection||error}</div>}
        {view==='Joined views'?<JoinedViews request={request}/>:
        browsing?<Connections request={request} create={source=>go('New pipeline',source)}/>:
        creating?<Create initialSource={initialSource} names={names} request={request} created={select} cancel={()=>go('Overview')}/>:
        !status?<p className="empty">Loading pipeline…</p>:<>
          <div className="headline pipeline-heading">
            <div className="heading"><h1>{view==='Overview'?name:view}</h1><span className={'badge '+health.toLowerCase()}>{health}</span></div>
            {status.config && <Action variant={running?'pause':'resume'} icon={running?'pause':'play'}
              busy={busy} disabled={!!connection} onClick={()=>change(running?'pause':'start')}>
              {running?'Pause pipeline':'Resume pipeline'}
            </Action>}
          </div>
          {!status.config?<Action variant="primary" icon="add" onClick={()=>go('New pipeline')}>Configure a pipeline</Action>:
            <GroupView key={name} routes={routes} view={view} busy={busy||!!connection}
              runDemo={async (route,table)=>{
                const response=await request('/api/groups/'+name+'/demo',{route,table})
                setRefresh(n=>n+1)
                return (await response.json()).value
              }}
              change={cmd=>change('connection',cmd)} recover={route=>change('recover',undefined,route)} open={()=>go('Activity log')}/>}
        </>}
      </main>
    </div>
  </div>
}

const local = import.meta.env.MODE !== 'website' && ['localhost','127.0.0.1'].includes(location.hostname)
function App() {
  const [page,setPage]=useState(location.hash)
  const [demo,setDemo]=useState(()=>new Simulation())
  const [revision,setRevision]=useState(0)
  useEffect(()=>{
    const navigate=()=>{setPage(location.hash);window.scrollTo(0,0)}
    window.addEventListener('hashchange',navigate)
    return ()=>window.removeEventListener('hashchange',navigate)
  },[])
  function reset() {
    setDemo(new Simulation())
    setRevision(n=>n+1)
  }
  if(page==='#demo')return <DemoDefaults.Provider value={demo.defaults}>
    <Dashboard key={revision} demo={demo} reset={reset}/>
  </DemoDefaults.Provider>
  if(local && page==='#workspace')return <Dashboard reset={reset}/>
  return <Site page={page} local={local}/>
}
createRoot(document.getElementById('root')!).render(<App/>)
