import type { Route, Command } from './group'
import type { Endpoint, Table } from './connections'

type Config = Required<Pick<NonNullable<Route['config']>,'source_ref'|'destination_ref'|'tables'|'kind'|'in_stock'>> & Pick<NonNullable<Route['config']>,'mappings'>
type Row = Record<string,string>
type Change = { at:number; position:string; table:string; row:Row }
type Join = { name:string; left:string; right:string; left_key:string; right_key:string; mode:string }
type Worker = Route & {
  config:Config; progress:NonNullable<Route['progress']>; recent:string[]; throughput:{at:number;rows:number}[]
  queue:Change[]; retained:Change[]; rows:Record<string,Row[]>
}

const endpoints:Endpoint[] = [
  {name:'default',side:'source',kind:'postgres',address:'shop.demo / ecommerce'},
  {name:'warehouse',side:'source',kind:'postgres',address:'warehouse.demo / warehouse'},
  {name:'default',side:'destination',kind:'postgres',address:'reports.demo / analytics'},
  {name:'redis',side:'destination',kind:'redis',address:'cache.demo / redis'},
  {name:'search',side:'destination',kind:'elasticsearch',address:'index.demo / elasticsearch'}
]
const endpoint = (side:Endpoint['side'],name:string) => endpoints.find(e=>e.side===side&&e.name===name)!
function schema(name:string,fields:string):Table {
  return {name,columns:fields.split(' ').map(field=>{
    const [column,type,flag] = field.split(':')
    return {name:column,type,key:flag==='key',nullable:flag==='nullable'}
  })}
}
const tables:Record<string,Table[]> = {
  default:[
    schema('products','id:bigint:key name:text stock:integer'),
    schema('orders','id:bigint:key product_id:bigint quantity:integer'),
    schema('customers','id:bigint:key name:text email:text:nullable')
  ],
  warehouse:[schema('shipments','warehouse_id:integer:key shipment_id:bigint:key carrier:text shipped_at:timestamptz order_id:bigint')]
}
const sql:Record<string,string> = {
  products:'UPDATE products SET stock = stock + 1 WHERE id = 101 RETURNING stock;',
  orders:'UPDATE orders SET quantity = quantity + 1 WHERE id = 101 RETURNING quantity;',
  customers:"UPDATE customers SET name = CASE WHEN name = 'Alex' THEN 'Alex R.' ELSE 'Alex' END WHERE id = 101 RETURNING name;",
  shipments:'UPDATE shipments SET shipped_at = now() WHERE warehouse_id = 1 AND shipment_id = 101 RETURNING shipped_at;'
}
const returned:Record<string,string> = {products:'stock',orders:'quantity',customers:'name',shipments:'shipped_at'}
const timestamp = () => new Date().toISOString().slice(0,19).replace('T',' ')
function log(w:Worker,event:string) {
  w.recent.push(timestamp()+'  '+event)
  if(w.recent.length>50) w.recent.shift()
}
function seed() {
  const rows:Record<string,Row[]> = {products:[],orders:[],customers:[],shipments:[]}
  for(let i=0;i<6;i++) {
    const id=String(101+i)
    rows.products.push({id,name:['Laptop','Keyboard','Mouse','Monitor','Dock','Headset'][i],stock:String(50+i)})
    rows.orders.push({id,product_id:id,quantity:String(i+1)})
    rows.customers.push({id,name:['Alex','Mina','Ari','Kai','Sam','Noor'][i],email:'shop'+id+'@example.com'})
    if(i<5) rows.shipments.push({warehouse_id:'1',shipment_id:id,carrier:['DHL','UPS','FedEx'][i%3],shipped_at:timestamp(),order_id:id})
  }
  return rows
}
function mapped(w:Worker,table:string) {
  const rule=w.config.mappings?.[table]
  const columns=tables[w.config.source_ref].find(t=>t.name===table)!.columns
    .filter(c=>!rule?.omit?.includes(c.name)).map(c=>({...c,name:rule?.rename?.[c.name]||c.name,type:rule?.convert?.[c.name]||c.type}))
  const rows=w.rows[table].map(row=>Object.fromEntries(Object.entries(row).filter(([key])=>!rule?.omit?.includes(key))
    .map(([key,value])=>[rule?.rename?.[key]||key,rule?.convert?.[key]==='boolean'?String(Number(value)!==0):value])))
  return {table:rule?.target||table,columns,rows,source:w.source,pipeline:w.route}
}

// Each tab owns its sources, workers and views. No simulated request reaches fetch.
export class Simulation {
  groups = new Map<string,Worker[]>()
  views = new Map<string,Join>()
  rows = seed()
  sequence = 0
  tick = 0
  automatic = true
  defaults = new Map<string,string>()

  constructor() {
    this.create('commerce',Object.keys(tables).flatMap(source_ref=>['default','redis'].map(destination_ref=>({
      source_ref,destination_ref,kind:endpoint('destination',destination_ref).kind,
      in_stock:false,tables:tables[source_ref].map(t=>t.name)
    }))))
    this.views.set('order_shipments',{name:'order_shipments',left:'orders',right:'shipments',left_key:'id',right_key:'order_id',mode:'left'})
  }
  get workers() { return [...this.groups.values()].flat() }
  position() { return '0/'+(0x16daa80+this.sequence*96).toString(16).toUpperCase() }

  create(name:string,configs:Config[]) {
    if(this.groups.has(name)) throw Error('Choose a different pipeline name.')
    const workers = configs.map((config,i)=>{
      const rows=Object.fromEntries(config.tables.map(t=>[t,[...this.rows[t]]]))
      for(const table of config.tables) {
        const rule=config.mappings?.[table]
        const names=new Set<string>()
        for(const {name:key} of tables[config.source_ref].find(t=>t.name===table)!.columns) {
          const output=rule?.rename?.[key]||key
          if(names.has(output)) throw Error('Repeated output column '+output+' on '+table+'.')
          names.add(output)
          const type=rule?.convert?.[key]
          if(type==='integer' && rows[table].some(row=>!/^[-+]?\d+$/.test(row[key])))
            throw Error(table+'.'+key+' contains values that cannot be converted to integers.')
          if(type==='boolean' && rows[table].some(row=>!['0','1'].includes(row[key])))
            throw Error(table+'.'+key+' contains values that cannot be converted to booleans.')
        }
      }
      const delivered=Object.values(rows).reduce((n,r)=>n+r.length,0)
      const w:Worker={
        route:name+'_'+i,source:endpoint('source',config.source_ref).address,
        destination:endpoint('destination',config.destination_ref).address,config,
        demo_queries:Object.fromEntries(config.tables.map(t=>[t,sql[t]])),
        failures:0, running:true, capture_running:true,delivery_running:true,
        queue:[],retained:[],rows,recent:[],throughput:[{at:Math.floor(Date.now()/5000)*5,rows:delivered}],
        progress:{capture:this.position(),delivery:this.position(),bytes:0,pending:0,delivered,latency_ms:42}
      }
      log(w,'Delivered initial snapshot of '+delivered+' rows')
      return w
    })
    this.groups.set(name,workers)
  }
  capture(w:Worker,event:Change) {
    w.queue.push(event)
    w.progress.capture=event.position
    log(w,'Captured '+event.table+' update at '+event.position)
  }
  write(table:string,manual=true) {
    const rows=this.rows[table]
    const index=manual?0:this.sequence%rows.length
    const row={...rows[index]}
    const field=returned[table]
    if(table==='shipments')row[field]=timestamp()
    else if(table==='customers')row[field]=row[field]==='Alex'?'Alex R.':'Alex'
    else row[field]=String(Number(row[field])+1)
    rows[index]=row
    this.sequence++
    const event={table,row,at:Date.now(),position:this.position()}
    for(const w of this.workers) {
      if(!w.config.tables.includes(table))continue
      // A fresh commit cannot overtake retained WAL after capture resumes.
      if(w.running && w.capture_running && !w.retained.length)this.capture(w,event)
      else w.retained.push(event)
    }
    return row[field]
  }
  advance(automatic:boolean) {
    this.tick++
    for(const w of this.workers) {
      if(!w.running) continue
      if(w.delivery_running && w.queue.length) {
        const batch=w.queue.splice(0,3)
        for(const {table,row} of batch) {
          const key=table==='shipments'?'shipment_id':'id'
          const rows=w.rows[table]
          rows[rows.findIndex(r=>r[key]===row[key])]=row
        }
        const last=batch[batch.length-1]
        w.progress.delivery=last.position
        w.progress.delivered+=batch.length
        w.progress.latency_ms=Date.now()-last.at
        const at=Math.floor(Date.now()/5000)*5
        const bucket=w.throughput.at(-1)
        if(bucket?.at===at)bucket.rows+=batch.length
        else w.throughput.push({at,rows:batch.length})
        if(w.throughput.length>720)w.throughput.shift()
        log(w,'Delivered '+batch.length+(batch.length===1?' change':' changes')+' through '+last.position)
      }
      if(w.capture_running)for(const event of w.retained.splice(0,6))this.capture(w,event)
    }
    if(automatic && this.tick%3===0) {
      const cycle=['orders','shipments','products','shipments','customers','orders']
      this.write(cycle[(this.tick/3-1)%cycle.length],false)
    }
  }
  status(w:Worker):Route {
    const {queue,retained,rows,...state}=w
    const capture_running=w.running&&w.capture_running
    const delivery_running=w.running&&w.delivery_running
    return {...state,capture_running,delivery_running,wal_bytes:retained.length*256,
      health:{source:capture_running?'streaming':'paused',destination:delivery_running?'connected':'paused'},
      progress:{...state.progress,pending:queue.length,bytes:queue.length*256}}
  }
  catalog() {
    const entries=new Map<string,ReturnType<typeof mapped>>()
    for(const w of this.workers.filter(w=>w.config.kind==='postgres'))for(const table of w.config.tables) {
      const entry=mapped(w,table)
      // Keep separately simulated targets distinct when two pipelines use the same table.
      if(entries.has(entry.table))entry.table=w.route+'.'+entry.table
      entries.set(entry.table,entry)
    }
    return entries
  }
  join(view:Join) {
    const catalog=this.catalog()
    const left=catalog.get(view.left)!,right=catalog.get(view.right)!
    const columns=[left,right].flatMap(t=>t.columns.map(c=>t.table+'.'+c.name))
    const rows=left.rows.flatMap(a=>{
      const matches=right.rows.filter(b=>b[view.right_key]===a[view.left_key])
      if(!matches.length && view.mode==='left')return [[...Object.values(a),...right.columns.map(()=>null)]]
      return matches.map(b=>[...Object.values(a),...Object.values(b)])
    })
    return {columns,rows,more:false}
  }
  request(path:string,body?:unknown) {
    const [, ,resource,name,action]=path.split('/')
    if(resource==='endpoints') {
      if(!name)return endpoints
      const e=endpoint(name as Endpoint['side'],action)
      return {elapsed_ms:8,wal_level:'logical',tables:e.side==='source'?tables[e.name]:
        e.kind==='postgres'?[...this.catalog().values()].map(t=>({name:t.table,columns:t.columns})):undefined}
    }
    if(path.startsWith('/api/tables?'))return tables[new URLSearchParams(path.split('?')[1]).get('source')!]
    if(resource==='joins') {
      if(action)return this.join(this.views.get(action)!)
      if(!body)return {tables:[...this.catalog().values()],views:[...this.views.keys()]}
      const view=body as Join
      const result=this.join(view)
      if(view.name) {
        if(this.views.has(view.name))throw Error('Choose a unique view name.')
        this.views.set(view.name,view)
      }
      return result
    }
    if(resource!=='groups')throw Error('Unavailable in the simulation.')
    if(!name)return [...this.groups.keys()]
    if(action==='create') {
      this.create(name,(body as {routes:Config[]}).routes)
      return {}
    }
    const group=this.groups.get(name)!
    if(!action)return group.map(w=>this.status(w))
    if(action==='demo')return {value:this.write((body as {table:string}).table)}
    if(action==='connection') {
      const {side,alias,run}=body as Command
      for(const w of group)if(w.config[side==='source'?'source_ref':'destination_ref']===alias) {
        if(side==='source')w.capture_running=run
        else w.delivery_running=run
        log(w,(run?'Resumed ':'Paused ')+(side==='source'?'capture':'delivery'))
      }
    } else if(action==='start'||action==='pause') {
      for(const w of group) {
        w.running=action==='start'
        log(w,w.running?'Started pipeline':'Paused pipeline')
      }
    } else throw Error('Unknown demo action.')
    return {}
  }
}
