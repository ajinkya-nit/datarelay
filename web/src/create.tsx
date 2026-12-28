import {useState,useEffect} from 'react'
import { Action } from './button'
import { connector, useEndpoints, type Table } from './connections'

type Rule = {target:string;rename:Record<string,string>;convert:Record<string,string>;omit:string[]}

export function Create({request,created,cancel,initialSource,names}:{
  initialSource:string
  names:string[]
  request:(path:string,body?:unknown)=>Promise<Response>
  created:(name:string)=>void
  cancel:()=>void
}) {
  const {endpoints,error:connectionError}=useEndpoints(request)
  const [source,setSource]=useState(initialSource)
  const [destinations,setDestinations]=useState<string[]>(['default'])
  const [name,setName]=useState('')
  const [completed,setCompleted]=useState<string[]>([])
  const targets=endpoints.filter(e=>e.side==='destination' && destinations.includes(e.name))
  const routes=targets.map(target=>({target,name:targets.length===1?name:name+'_'+target.name.replaceAll('-','_')}))
  const valid=!!name && routes.length>0 && routes.every(r=>/^[a-z][a-z0-9_]{0,31}$/.test(r.name) && r.name!=='v1' && !names.includes(r.name))
  const [catalog,setCatalog]=useState<Table[]>([])
  const [rules,setRules]=useState<Record<string,Rule>>({})
  const [stock,setStock]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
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
    setError('')
    const done=[...completed]
    try{
      for(const route of routes){
        if(done.includes(route.name))continue
        await request('/api/pipelines/'+route.name+'/create',{
          tables:Object.keys(rules),source_ref:source,destination_ref:route.target.name,
          kind:route.target.kind,mappings:rules,in_stock:stock && Boolean(rules.products)
        })
        done.push(route.name)
        setCompleted([...done])
      }
      created(done[0])
    }catch(error){setError(String(error))}
    finally{setBusy(false)}
  }
  return <section className="panel">
    <h2>New pipeline</h2>
    <fieldset disabled={busy||completed.length>0}>
    <div className="my-5 grid gap-4 md:grid-cols-2">
      <label>Name<input required placeholder="inventory" value={name} onChange={e=>setName(e.target.value)}/></label>
      <label>Source<select value={source} onChange={e=>setSource(e.target.value)}>{endpoints.filter(e=>e.side==='source').map(e=><option key={e.name} value={e.name}>{e.name} · {e.address}</option>)}</select></label>
    </div>
    <h2>Destinations</h2>
    <div className="destination-options">
      {endpoints.filter(e=>e.side==='destination').map(e=><label key={e.name}>
        <input type="checkbox" checked={destinations.includes(e.name)} onChange={ev=>setDestinations(ev.target.checked?[...destinations,e.name]:destinations.filter(n=>n!==e.name))}/>
        <span>{e.name} · {connector[e.kind]}<small>{e.address}</small></span>
      </label>)}
    </div>
    {targets.length>1 && <p className="muted mb-4">Each destination gets its own pipeline, queue and checkpoints. The table mappings apply to all destinations.</p>}
    {name && routes.length>0 && <p className="muted mb-4">{valid?routes.map(r=>r.name).join(' · '):'Use a unique name with up to 32 lowercase letters, digits or underscores, starting with a letter. Include destination suffixes in the limit.'}</p>}
    <h2>Tables with primary keys</h2>
    {catalog.map(t=>{
      const rule=rules[t.name]
      return <div key={t.name} className="border-b border-slate-200 py-3">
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
    </fieldset>
    {completed.length>0 && <p className="synced mt-4">Started {completed.join(', ')}</p>}
    {(error||connectionError) && <p role="alert" className="mt-4 warning">{error||connectionError}</p>}
    <div className="mt-5 flex gap-3">
      <Action variant="primary" icon="play" busy={busy} disabled={!valid || !Object.keys(rules).length || completed.length>0} onClick={save}>{targets.length>1?'Create '+targets.length+' pipelines':'Create and start'}</Action>
      <Action icon="close" disabled={busy} onClick={completed.length?()=>created(completed[0]):cancel}>{completed.length?'View started pipeline':'Cancel'}</Action>
    </div>
  </section>
}
