import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { Topology } from './topology'

const pages=[['#home','Overview'],['#architecture','Architecture'],['#docs','Documentation']]
const stages=[
  {icon:'wal',title:'Capture committed changes',description:'DataRelay copies the selected tables, then follows the PostgreSQL write-ahead log (WAL). Only committed transactions enter the queue.',
   detail:'A logical replication slot and an exported snapshot share a starting position. Changes made during the initial copy stay in the WAL until the stream catches up. The Go decoder groups row changes by transaction.',files:'source.go · capture.go · decode.go'},
  {icon:'queue',title:'Buffer each route separately',description:'Each source and destination pair has its own SQLite queue. If Redis goes offline, PostgreSQL can keep receiving updates.',
   detail:'The queue stores a transaction and its capture position together. The worker acknowledges that position only after the SQLite commit succeeds. If a queue fills up, capture slows and PostgreSQL may retain more WAL.',files:'queue.go · engine.go'},
  {icon:'delivered',title:'Resume delivery in order',description:'A delivery worker applies queued transactions in sequence. Checkpoints show which changes have reached each destination.',
   detail:'Delivery attempts are at least once. For PostgreSQL, a marker commits alongside the data so retries can skip an applied transaction. Redis uses hashes and Elasticsearch uses stable document IDs. Independent routes can catch up at different times.',files:'sink.go · connectors.go'}
] as const

function BrandLink(){
  return <a href="#home" className="brand"><img src="/relay.svg" alt=""/>DataRelay</a>
}
function DemoLink(){
  return <a className="site-cta" href="#demo">Explore live demo <Icon name="forward"/></a>
}
function Home(){
  return <>
    <div className="hero">
      <div className="site-bound">
        <div className="kicker"><Icon name="activity"/> Change data capture</div>
        <h1>Real-time replication<br/>for <em>PostgreSQL.</em></h1>
        <p>Stream changes to PostgreSQL, Redis and Elasticsearch. Keep data flowing when a destination goes offline.</p>
        <div className="hero-actions"><DemoLink/><a href="#architecture"><Icon name="branch"/>View architecture</a></div>
        <Topology/>
      </div>
    </div>
    <section className="site-bound site-section">
      <div className="kicker">How it works</div>
      <h2>Follow a change from commit to delivery.</h2>
      <div className="stage-grid">{stages.map((s,i)=><article key={s.title}>
        <div><Icon name={s.icon}/><code>0{i+1}</code></div><h3>{s.title}</h3><p>{s.description}</p>
      </article>)}</div>
    </section>
    <section className="site-bound demo-invite">
      <div><h2>What happens when Redis stops?</h2><p>Pause delivery and watch the queue grow in a browser simulation. No login required.</p></div>
      <DemoLink/>
    </section>
  </>
}

function Architecture(){
  const [step,setStep]=useState(0)
  const current=stages[step]
  return <div className="site-bound site-section architecture">
    <div className="kicker">Architecture</div>
    <h1>Inside a replication route</h1>
    <p>One Go process runs independent capture and delivery workers. Each route owns a replication slot, a durable SQLite queue and two checkpoints.</p>
    <div className="diagram-surface"><Topology/></div>
    <div className="stage-tabs">{['Capture','Queue','Delivery'].map((name,i)=>
      <button key={name} aria-pressed={step===i} onClick={()=>setStep(i)}><Icon name={stages[i].icon}/>{name}</button>)}</div>
    <article className="technical" aria-live="polite"><h2>{current.title}</h2><p>{current.detail}</p><code>{current.files}</code></article>
    <a className="read-link" href="#docs">Read the documentation <Icon name="forward"/></a>
  </div>
}

const topics=['Start the demo','Test a backlog','Build a pipeline','Join two sources','Read checkpoints','Run locally']
function Docs(){
  const [index,setIndex]=useState(0)
  const articles=[
    <><p>The public demo runs in your browser. It starts with a commerce pipeline that sends two PostgreSQL sources to both analytics and Redis. Each visitor gets a separate copy of the data.</p>
      <ol><li>Open the demo and watch <b>Rows delivered</b> increase as orders and shipments change.</li>
      <li>Turn off <b>Auto data</b> to control each new write. Existing queues will keep draining.</li>
      <li>Click the pencil on ecommerce to preview the products query. Save it, then click <b>Run query</b>. One write reaches two subscribed routes.</li></ol>
      <p><b>Reset demo</b> restores the sample data, presets, pipelines and views. Reloading the page also starts over. All SQL, timings and storage in the public demo are simulated.</p><DemoLink/></>,
    <><p>Use this exercise to see why capture and delivery have separate checkpoints.</p>
      <ol><li>Turn off Auto data and wait for zero pending changes. Pause Redis, leaving both sources running.</li>
      <li>Run the products query three times on ecommerce. Analytics receives three changes while the Redis route holds three pending changes.</li>
      <li>Filter Route checkpoints by Pending and open the Redis route. Compare its capture and delivery positions.</li>
      <li>Resume Redis. Its queue drains and the checkpoints match again.</li></ol>
      <p>Pausing a source stops capture. New changes wait in the source log instead of entering the SQLite queue.</p><DemoLink/></>,
    <><p>Open <b>Connections</b> and test a PostgreSQL source. Inspect the table names, types and primary keys, then choose <b>Use as source</b>.</p>
      <ol><li>Enter a unique name such as <code>stock_search</code>.</li><li>Select ecommerce as the source and Elasticsearch as the destination. Deselect analytics if you only want search.</li>
      <li>Choose products. Expand the mappings to rename fields, change types or omit non-key columns.</li><li>Click <b>Create and start</b>. Select the new pipeline in the sidebar and inspect Configuration.</li></ol>
      <p>In the real engine, PostgreSQL targets need compatible, dedicated tables. A successful connection test alone does not check replication privileges.</p></>,
    <><p><b>Joined views</b> reads rows that have reached the analytics destination. The example pairs ecommerce orders with warehouse shipments.</p>
      <pre>orders.id = shipments.order_id</pre><p>A left join keeps orders without shipments and displays NULL for missing fields. An inner join shows only matches.</p>
      <p>Select <b>Create a view</b>, choose tables from different sources, pick the columns above and preview the rows. Enter a name and save. Results refresh every five seconds.</p>
      <p>Each route commits independently. One side may still be catching up when the view is read.</p></>,
    <><p>A log sequence number (LSN) identifies a position in PostgreSQL’s write-ahead log. Compare positions within the same route.</p>
      <dl><dt>Capture LSN</dt><dd>The latest change safely recorded in the queue.</dd><dt>Delivery LSN</dt><dd>The latest change applied at the destination.</dd>
      <dt>Pending changes</dt><dd>Captured changes awaiting delivery. One source write can appear in several queues.</dd>
      <dt>Retained WAL</dt><dd>Log data still needed by the replication slot. Check this when capture is paused, even if the queue looks empty.</dd></dl>
      <a className="read-link" href="#architecture">Explore the architecture <Icon name="forward"/></a></>,
    <><p>To use the real Go engine, start Docker Desktop and open PowerShell 7 in your DataRelay checkout. Install Go 1.27.5 or later and Node.js 22.12 or later.</p>
      <pre>{'.\\demo.ps1'}</pre><p>The script starts the PostgreSQL containers and builds the dashboard. To enable the optional connectors, run this in another terminal after setup.</p>
      <pre>docker compose up -d redis elasticsearch</pre><p>Visit <code>http://127.0.0.1:8080/#workspace</code> locally. Sign in with the token in <code>state/dashboard.token</code>. Keep that token and your database credentials private.</p>
      <p>Preserve the state directory, database volumes and .env together. This keeps checkpoints aligned with the databases across restarts.</p></>
  ]
  return <section className="site-bound site-section docs">
    <div className="kicker">Documentation</div><h1>DataRelay guide</h1>
    <div className="docs-layout">
      <nav aria-label="Documentation topics">{topics.map((name,i)=>
        <button key={name} aria-current={i===index?'page':undefined} onClick={()=>setIndex(i)}>{name}<Icon name="next"/></button>)}</nav>
      <article><h2>{topics[index]}</h2>{articles[index]}</article>
    </div>
  </section>
}

export function Site({page,local}:{page:string;local:boolean}) {
  const current=pages.find(([href])=>href===page)??pages[0]
  useEffect(()=>{document.title='DataRelay · '+(current===pages[0]?'PostgreSQL replication':current[1])
    return ()=>{document.title='DataRelay · Dashboard'}
  },[current])
  return <div className="public-site">
    <div className="site-nav"><div className="site-bound">
      <BrandLink/>
      <nav aria-label="Site">{pages.map(([href,name])=><a key={href} href={href} aria-current={href===current[0]?'page':undefined}>{name}</a>)}</nav>
      {local?<a className="nav-demo" href="#workspace">Open workspace <Icon name="forward"/></a>:
        <a className="nav-demo" href="#demo"><Icon name="play"/>Try demo</a>}
    </div></div>
    <main>{page==='#docs'?<Docs/>:page==='#architecture'?<Architecture/>:<Home/>}</main>
    <footer className="site-bound"><BrandLink/><a href="#architecture">Architecture</a><a href="#docs">Documentation</a><a href="#demo">Live demo</a></footer>
  </div>
}
