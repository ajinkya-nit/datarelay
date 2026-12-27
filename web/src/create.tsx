import { useEffect, useState } from 'react'
import { StageIcon } from './icons'
import { Action } from './button'
import { endpointTitle, endpointDetails, useEndpoints, type Endpoint, type Table } from './connections'

type Rule = {target: string; rename: Record<string,string>; convert: Record<string,string>; omit: string[]}
type Draft = { mappings: Record<string,Rule>; in_stock: boolean; destinations: string[] }
type Request = (path: string, body?: unknown) => Promise<Response>

function SourceTables({ source, draft, update, request, destinations }: {
  source: Endpoint; draft: Draft; update: (draft: Draft) => void; request: Request; destinations: Endpoint[]
}) {
  const [catalog, setCatalog] = useState<Table[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    request('/api/tables?source=' + encodeURIComponent(source.name)).then(r => r.json())
      .then(data => { if (active) setCatalog(data) }).catch(e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [source.name])

  function toggle(table: string) {
    const mappings = {...draft.mappings}
    if (mappings[table]) delete mappings[table]
    else mappings[table] = {target: table, rename: {}, convert: {}, omit: []}
    update({...draft, mappings})
  }
  function edit(table: string, partial: Partial<Rule>) {
    update({...draft, mappings: {...draft.mappings, [table]: {...draft.mappings[table], ...partial}}})
  }
  return <section className="source-draft">
    <h2>{source.address.split(' / ').at(-1)} <small>· {source.name}</small></h2>
    <div className="draft-targets">
      <small>Send to</small>
      {destinations.map(d => <label key={d.name}>
        <input type="checkbox" checked={draft.destinations.includes(d.name)} onChange={e => update({...draft,
          destinations: e.target.checked ? [...draft.destinations,d.name] : draft.destinations.filter(n => n !== d.name)})}/>
        {endpointTitle(d)}{d.name !== d.kind && ' · '+d.name}
      </label>)}
    </div>
    {error && <p role="alert" className="warning">{error}</p>}
    {!catalog && !error && <p className="muted">Loading tables…</p>}
    {catalog?.length === 0 && <p className="muted">No tables with primary keys found.</p>}
    {catalog?.map(t => {
      const rule = draft.mappings[t.name]
      return <div key={t.name} className="draft-table">
        <label><input type="checkbox" checked={!!rule} onChange={() => toggle(t.name)}/>{t.name}</label>
        {rule && <details>
          <summary>Table and column mappings</summary>
          <label>Target table<input value={rule.target} onChange={e => edit(t.name,{target:e.target.value})}/></label>
          {t.columns.map(c => <div className="grid items-center gap-2 md:grid-cols-4 mt-2" key={c.name}>
            <span>{c.name} <small>{c.type} {c.key && '· key'}</small></span>
            <input aria-label={'Rename '+c.name} placeholder={c.name} value={rule.rename[c.name]??''}
              onChange={e=>edit(t.name,{rename:{...rule.rename,[c.name]:e.target.value}})}/>
            {!c.key && <>
              <select aria-label={'Convert '+c.name} value={rule.convert[c.name]??''} onChange={e=>{
                const convert={...rule.convert}
                if(e.target.value)convert[c.name]=e.target.value
                else delete convert[c.name]
                edit(t.name,{convert})
              }}>
                <option value="">Keep type</option><option>text</option><option>integer</option><option>boolean</option>
              </select>
              <label><input type="checkbox" checked={rule.omit.includes(c.name)}
                onChange={e=>edit(t.name,{omit:e.target.checked?[...rule.omit,c.name]:rule.omit.filter(n=>n!==c.name)})}/> Omit</label>
            </>}
          </div>)}
        </details>}
      </div>
    })}
    {draft.mappings.products && <label className="mt-4 block"><input type="checkbox" checked={draft.in_stock}
      onChange={e=>update({...draft,in_stock:e.target.checked})}/> Only products with positive stock</label>}
  </section>
}

export function Create({request,created,cancel,initialSource,names}: {
  initialSource: string; names: string[]; request: Request; created: (name:string)=>void; cancel:()=>void
}) {
  const {endpoints,error:connectionError} = useEndpoints(request)
  const [name, setName] = useState('')
  const [destinations, setDestinations] = useState(['default'])
  const [drafts, setDrafts] = useState<Record<string,Draft>>({
    [initialSource]: { mappings:{}, in_stock:false, destinations:['default'] }
  })
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const sources = endpoints.filter(e => e.side === 'source')
  const targets = endpoints.filter(e => e.side === 'destination' && destinations.includes(e.name))
  const routes = Object.entries(drafts).flatMap(([source, draft]) =>
    targets.filter(t => draft.destinations.includes(t.name)).map(target => ({
      source_ref: source, destination_ref: target.name, kind: target.kind,
      tables: Object.keys(draft.mappings), mappings: draft.mappings,
      in_stock: draft.in_stock && Boolean(draft.mappings.products)
    })))
  const validName = /^[a-z][a-z0-9_]{0,31}$/.test(name) && !names.includes(name)
  const ready = routes.length > 0 && Object.values(drafts).every(d => d.destinations.length && Object.keys(d.mappings).length)
    && targets.every(target => routes.some(r => r.destination_ref === target.name))

  async function save() {
    setBusy(true)
    setError('')
    try {
      await request('/api/groups/'+name+'/create',{routes})
      created(name)
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }

  function toggleSource(source: string) {
    const next = {...drafts}
    if (next[source]) delete next[source]
    else next[source] = {mappings:{},in_stock:false,destinations:[...destinations]}
    setDrafts(next)
  }

  function toggleDestination(target: string) {
    const add = !destinations.includes(target)
    setDestinations(add ? [...destinations,target] : destinations.filter(t => t !== target))
    setDrafts(Object.fromEntries(Object.entries(drafts).map(([source,d]) => [source, {
      ...d, destinations: add ? [...d.destinations,target] : d.destinations.filter(t => t !== target)
    }])))
  }

  return <section className="panel create-group">
    <h1>New pipeline</h1>
    <fieldset disabled={busy}>
      <label>Pipeline name<input required placeholder="e.g. orders_to_redis" value={name} onChange={e=>setName(e.target.value)}/></label>
      {name && !validName && <p className="warning">Choose a unique name of up to 32 lowercase letters, digits or underscores, starting with a letter.</p>}
      {(['source','destination'] as const).map(side => <div key={side}>
        <h2>{side === 'source' ? 'Sources' : 'Destinations'}</h2>
        <div className="destination-options">
          {endpoints.filter(e=>e.side===side).map(e=><label key={e.name}>
            <input type="checkbox" checked={side==='source'?!!drafts[e.name]:destinations.includes(e.name)}
              onChange={()=>side==='source'?toggleSource(e.name):toggleDestination(e.name)}/>
            <StageIcon stage={side} kind={e.kind}/>
            <span>{endpointTitle(e)}<small>{endpointDetails(e)}</small></span>
          </label>)}
        </div>
      </div>)}
      <h2>Tables and routes</h2>
      {sources.filter(s=>drafts[s.name]).map(s=><SourceTables key={s.name} source={s} draft={drafts[s.name]}
        request={request} destinations={targets} update={draft=>setDrafts({...drafts,[s.name]:draft})}/>)}
    </fieldset>
    {(error||connectionError) && <p role="alert" className="mt-4 warning">{error||connectionError}</p>}
    <div className="draft-footer">
      <span className={validName ? 'muted' : 'warning'} aria-live="polite">
        {!name ? 'Enter a pipeline name at the top of the form.' :
          !validName ? 'Use a unique pipeline name of up to 32 lowercase letters, digits or underscores, starting with a letter.' :
          ready ? routes.length+' independent '+(routes.length===1?'route':'routes') :
          'Select tables and destinations for each source.'}
      </span>
      <Action variant="primary" icon="play" busy={busy} disabled={!validName || !ready} onClick={save}>Create and start</Action>
      <Action icon="close" disabled={busy} onClick={cancel}>Cancel</Action>
    </div>
  </section>
}
