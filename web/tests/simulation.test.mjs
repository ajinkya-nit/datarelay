import test from 'node:test'
import assert from 'node:assert/strict'
import { Simulation } from '../src/simulation.ts'

const group = '/api/groups/commerce'
const routes = sim => sim.request(group)
const pause = (sim,alias,run=false) => sim.request(group+'/connection',{side:alias==='redis'?'destination':'source',alias,run})
const product = sim => sim.request(group+'/demo',{route:'commerce_0',table:'products'}).value
const count = sim => routes(sim).map(r=>r.progress.pending)

test('a paused Redis queues each write once while analytics catches up',()=>{
  const sim = new Simulation()
  pause(sim,'redis')
  assert.deepEqual([product(sim),product(sim),product(sim)],['51','52','53'])
  assert.deepEqual(count(sim),[3,3,0,0])
  sim.advance(false)
  assert.deepEqual(count(sim),[0,3,0,0])
  const held = routes(sim)[1].progress
  assert.notEqual(held.capture,held.delivery)
  pause(sim,'redis',true)
  sim.advance(false)
  assert.deepEqual(count(sim),[0,0,0,0])
  assert.equal(routes(sim)[1].progress.delivery,held.capture)
  assert.equal(sim.workers[1].rows.products[0].stock,'53')
  assert.ok(routes(sim)[1].recent.some(line=>line.includes('Delivered 3')))
})

test('stopped capture retains source changes and replays them in order',()=>{
  const sim = new Simulation()
  pause(sim,'default')
  for(let i=0;i<7;i++)product(sim)
  assert.deepEqual(count(sim),[0,0,0,0])
  assert.ok(routes(sim)[0].wal_bytes>0)
  pause(sim,'default',true)
  product(sim)
  for(let i=0;i<4;i++)sim.advance(false)
  assert.equal(sim.workers[0].rows.products[0].stock,'58')
  assert.equal(routes(sim)[0].wal_bytes,0)
})
test('automatic traffic stops independently of draining and pipeline pauses',()=>{
  const sim = new Simulation()
  for(let i=0;i<3;i++)sim.advance(true)
  assert.deepEqual(count(sim),[1,1,0,0])
  sim.request(group+'/pause',{})
  sim.advance(false)
  assert.deepEqual(count(sim),[1,1,0,0])
  sim.request(group+'/start',{})
  for(let i=0;i<8;i++)sim.advance(false)
  assert.deepEqual(count(sim),[0,0,0,0])
  assert.equal(sim.sequence,1)
})
test('joined views read delivered rows, support inner joins and persist within a session',()=>{
  const sim = new Simulation()
  const joins='/api/joins/default'
  const first=()=>sim.request(joins+'/order_shipments').rows[0][2]
  assert.equal(first(),'1')
  sim.write('orders')
  assert.equal(first(),'1')
  sim.advance(false)
  assert.equal(first(),'2')
  const result=sim.request(joins,{name:'matched',left:'orders',left_key:'id',right:'shipments',right_key:'order_id',mode:'inner'})
  assert.equal(result.rows.length,5)
  assert.deepEqual(sim.request(joins+'/matched'),result)
})
test('creating routes uses the selected tables and leaves other sessions untouched',()=>{
  const sim = new Simulation()
  const schema=sim.request('/api/endpoints/source/default/test',{})
  assert.deepEqual(schema.tables,sim.request('/api/tables?source=default'))
  sim.request('/api/groups/catalog/create',{routes:[{source_ref:'default',destination_ref:'search',kind:'elasticsearch',tables:['products']}]})
  sim.write('orders')
  product(sim)
  assert.equal(sim.request('/api/groups/catalog')[0].progress.pending,1)
  sim.defaults.set('preset','orders')
  const fresh = new Simulation()
  assert.deepEqual(fresh.request('/api/groups'),['commerce'])
  assert.equal(fresh.defaults.size,0)
  assert.equal(product(fresh),'51')
  assert.deepEqual(count(fresh),[1,1,0,0])
})

test('mappings reach catalog and joined data and reject invalid conversions',()=>{
  const sim=new Simulation()
  const config={source_ref:'default',destination_ref:'default',kind:'postgres',tables:['orders'],
    mappings:{orders:{target:'sales',rename:{quantity:'units'},omit:['product_id'],convert:{quantity:'text'}}}}
  sim.create('sales',[config])
  const table=sim.catalog().get('sales')
  assert.deepEqual(table.columns.map(c=>c.name),['id','units'])
  assert.equal(table.columns[1].type,'text')
  assert.deepEqual(table.rows[0],{id:'101',units:'1'})
  const invalid={...config,mappings:{orders:{convert:{quantity:'boolean'}}}}
  assert.throws(()=>sim.create('broken',[invalid]),/booleans/)
  assert.equal(sim.groups.has('broken'),false)
})
