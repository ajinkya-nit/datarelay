import {useState,useEffect} from 'react'
import { Action } from './button'

type Field = {name:string;type:string;key:boolean}
type Table = {name:string;columns:Field[]}
type Rule = {target:string;rename:Record<string,string>;convert:Record<string,string>;omit:string[]}
type Connections = {source:string[];destination:string[]}

export function Create({request,created,cancel}:{
  request:(path:string,body?:unknown)=>Promise<Response>
  created:(name:string)=>void
  cancel:()=>void
}) {
  const [connections,setConnections]=useState<Connections>({source:['default'],destination:['default']})
  const [source,setSource]=useState('default')
  const [destination,setDestination]=useState('default')
  const [name,setName]=useState('')
  const [kind,setKind]=useState('postgres')
  const [catalog,setCatalog]=useState<Table[]>([])
  const [rules,setRules]=useState<Record<string,Rule>>({})
  const [stock,setStock]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    request('/api/connections').then(r=>r.json()).then(setConnections).catch(e=>setError(String(e)))
  },[])
  useEffect(()=>{
    let active=true
    setRules({})
    setCatalog([])
    setError('')
    request('/api/tables?source='+encodeURIComponent(source)).then(r=>r.json())
      .then(data=>{if(active)setCatalog(data)}).catch(e=>{if(active)setError(String(e))})
    return ()=>{active=false}
  },[source])
  function toggle(table:string) {
    const copy={...rules}
    if(copy[table]) delete copy[table]
    else copy[table]={target:table,rename:{},convert:{},omit:[]}
    setRules(copy)
  }
  function update(table:string,partial:Partial<Rule>){
    setRules({...rules,[table]:{...rules[table],...partial}})
  }
  async function save(){
    setBusy(true)
    try{
      await request('/api/pipelines/'+name+'/create',{
        tables:Object.keys(rules),source_ref:source,destination_ref:destination,
        kind,mappings:rules,in_stock:stock && Boolean(rules.products)
      })
      created(name)
    }catch(error){setError(String(error))}
    finally{setBusy(false)}
  }
  return <section className="panel">
    <h2>New pipeline</h2>
    <div className="my-5 grid gap-4 md:grid-cols-2">
      <label>Name<input required placeholder="inventory" value={name} onChange={e=>setName(e.target.value)}/></label>
      <label>Source<select value={source} onChange={e=>setSource(e.target.value)}>{connections.source.map(v=><option key={v}>{v}</option>)}</select></label>
      <label>Destination<select value={destination} onChange={e=>setDestination(e.target.value)}>{connections.destination.map(v=><option key={v}>{v}</option>)}</select></label>
      <label>Connector<select value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="postgres">PostgreSQL</option><option value="redis">Redis</option><option value="elasticsearch">Elasticsearch</option>
      </select></label>
    </div>
    <h2>Tables with primary keys</h2>
    {catalog.map(t=>{
      const rule=rules[t.name]
      return <div key={t.name} className="border-b border-slate-700 py-3">
        <label><input type="checkbox" checked={!!rule} onChange={()=>toggle(t.name)}/> {t.name}</label>
        {rule && <div className="mt-3 space-y-3">
          <label>Target table<input value={rule.target} onChange={e=>update(t.name,{target:e.target.value})}/></label>
          {t.columns.map(c=><div className="grid items-center gap-2 md:grid-cols-4" key={c.name}>
            <span>{c.name} <small>{c.type} {c.key && '· key'}</small></span>
            <input aria-label={'Rename '+c.name} placeholder={c.name} value={rule.rename[c.name]??''}
              onChange={e=>update(t.name,{rename:{...rule.rename,[c.name]:e.target.value}})}/>
            {!c.key && <>
              <select aria-label={'Convert '+c.name} value={rule.convert[c.name]??''} onChange={e=>{
                const convert={...rule.convert}
                if(e.target.value)convert[c.name]=e.target.value
                else delete convert[c.name]
                update(t.name,{convert})
              }}>
                <option value="">Keep type</option><option>text</option><option>integer</option><option>boolean</option>
              </select>
              <label><input type="checkbox" checked={rule.omit.includes(c.name)}
                onChange={e=>update(t.name,{omit:e.target.checked?[...rule.omit,c.name]:rule.omit.filter(n=>n!==c.name)})}/> Omit</label>
            </>}
          </div>)}
        </div>}
      </div>
    })}
    {rules.products && <label className="mt-4 block"><input type="checkbox" checked={stock} onChange={e=>setStock(e.target.checked)}/> Only products with positive stock</label>}
    {error && <p role="alert" className="mt-4 warning">{error}</p>}
    <div className="mt-5 flex gap-3">
      <Action variant="primary" icon="play" busy={busy} disabled={!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || !Object.keys(rules).length} onClick={save}>Create and start</Action>
      <Action icon="close" disabled={busy} onClick={cancel}>Cancel</Action>
    </div>
  </section>
}
