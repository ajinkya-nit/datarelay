// A projected tile with separate top and side surfaces, drawn at a common scale.
function Tile({face='paper',width=1,y=0}:{face?:string;width?:number;y?:number}) {
  return <g transform={'translate(0 '+y+') scale('+width+')'}>
    <path d="M-84 0v12q0 5 7 9l67 34q10 5 20 0l67-34q7-4 7-9V0Z" fill={'url(#'+face+'Edge)'}/>
    <path d="M-77-8-10-42Q0-47 10-42L77-8Q91 0 77 8L10 42Q0 47-10 42L-77 8Q-91 0-77-8Z"
      stroke={face==='paper'?'#ced5de':'#ffffff80'} strokeWidth="1.3" fill={'url(#'+face+')'}/>
    {face==='relay' && <>
      <path d="m-64 22 23 12" stroke="#8d2306" strokeWidth="3" strokeLinecap="round"/>
      {[-28,-21,-14].map(x=><circle key={x} cx={x} cy={55+x/2} r="1.8" fill="#fffbd1"/>)}
      <path d="m45 32 23-12" stroke="#ffb87e" strokeDasharray="2 2" strokeWidth="5"/>
    </>}
  </g>
}

function Database() {
  return <g>
    {[0,-18,-36].map(y=><g key={y} transform={'translate(0 '+y+')'}>
      <path d="M-34-9v15a34 15 0 0 0 68 0V-9" fill="url(#dbEdge)"/>
      <ellipse cy="-9" rx="34" ry="15" stroke="#afd3ff" fill="url(#db)"/>
      <circle cx="-21" cy="7" r="2.2" fill="#d3f4ff"/>
    </g>)}
    <ellipse cy="-45" rx="27" ry="10.5" fill="none" stroke="#fff" opacity=".45"/>
  </g>
}
function Endpoint({x,y,title,detail,left=false,kind='db'}:{x:number;y:number;title:string;detail:string;left?:boolean;kind?:string}) {
  return <g transform={'translate('+x+' '+y+')'}>
    <Tile width={.78} y={8}/>
    <g filter="url(#soft)"><ellipse cx="0" cy="9" rx="36" ry="14" fill="#263855" opacity=".3"/></g>
    {kind==='db'?<Database/>:kind==='redis'?<>
      {[8,-5,-18].map(v=><Tile key={v} face="ruby" y={v} width={.52}/>)}
      <path fill="white" d="m-24-18 9-4 9 4-9 4zm22-7 7-4 8 4-8 4zm10 9 11-6 6 6zm-15 4 7-3 8 4-7 4z"/>
    </>:<g transform="translate(0 -21)">
      <circle r="29" cy="2" fill="#143851"/>
      <path d="M-29-8a30 30 0 0 1 58 0z" fill="#16b8aa"/>
      <path d="M-30-5H2a6 6 0 0 1 0 12h-32Z" fill="#f5ce3c"/>
      <path d="M-28 10h56a30 30 0 0 1-56 0Z" fill="#3479ee"/>
    </g>}
    <g transform={'translate('+(left?-84:84)+' -4)'} textAnchor={left?'end':'start'} fill="#172339" className="map-label">
      <text fontSize="17" fontWeight="620">{title}</text>
      <text y="21" fontSize="13" fill="#647187">{detail}</text>
    </g>
  </g>
}
const gradients = {
  paper:['#fff','#fbfcff','#edf1f6'],paperEdge:['#e8edf2','#c1cddc','#f5f7f9'],
  relay:['#ff8742','#ff611f','#f74910'],relayEdge:['#e2440b','#b83109','#ff7733'],
  db:['#c7e4ff','#78afff','#5891ef'],dbEdge:['#1f55bb','#5999ff','#1448ae'],
  ruby:['#ff8274','#ff5247','#e63929'],rubyEdge:['#cf372d','#a91d18','#ee4d38']
}
export function Topology() {
  const wires=['M235 114H360Q380 114 400 130L435 157Q455 174 480 174H560',
    'M235 256H360Q380 256 400 240L435 213Q455 196 480 196H560',
    'M560 175H655Q675 175 691 155L747 87Q763 67 784 67H885',
    'M560 185H885','M560 195H655Q675 195 691 215L747 283Q763 303 784 303H885']
  return <svg className="topology" viewBox="0 -16 1120 375" role="img" aria-label="PostgreSQL sources ecommerce and warehouse flow through DataRelay to PostgreSQL, Redis and Elasticsearch.">
    <defs>
      {Object.entries(gradients).map(([id,stops])=><linearGradient key={id} id={id} x2="1" y2={id.endsWith('Edge')?'0':'1'}>
        {stops.map((color,i)=><stop key={i} offset={i/2} stopColor={color}/>)}
      </linearGradient>)}
      <filter id="soft" x="-50%" y="-100%" width="200%" height="300%"><feGaussianBlur stdDeviation="7"/></filter>
    </defs>
    {wires.map((d,i)=><g key={d} fill="none" strokeLinecap="round">
      <path d={d} stroke="#d8dfe8" strokeWidth="7"/>
      <path d={d} stroke="white" strokeWidth="5"/>
      <path d={d} stroke={i<2?'#588fea':'#fb722f'} strokeWidth="1.5" strokeDasharray="4 5"/>
      <path className="data-pulse" pathLength="100" d={d} stroke={i<2?'#3579ec':'#ff5318'} strokeWidth="6" strokeDasharray="1 99" style={{animationDelay:-i*.72+'s'}}/>
    </g>)}
    <g fill="#24375b" opacity=".18" filter="url(#soft)">
      {[[235,114],[235,256],[885,67],[885,185],[885,303],[560,185]].map(([x,y])=><ellipse key={y} cx={x} cy={y+32} rx={x===560?114:61} ry={x===560?51:22}/>)}
    </g>
    <Endpoint x={235} y={114} title="ecommerce" detail="PostgreSQL" left/>
    <Endpoint x={235} y={256} title="warehouse" detail="PostgreSQL" left/>
    <Endpoint x={885} y={67} title="PostgreSQL" detail="Analytics"/>
    <Endpoint x={885} y={185} title="Redis" detail="Cache" kind="redis"/>
    <Endpoint x={885} y={303} title="Elasticsearch" detail="Search" kind="elastic"/>
    <g transform="translate(560 184)">
      <Tile width={1.42}/>
      <Tile face="relay" width={1.08} y={-16}/>
      <Tile face="relay" width={1.08} y={-41}/>
      <Tile face="relay" width={1.08} y={-66}/>
      <g transform="translate(0 -66) matrix(1.2 .61 -1.2 .61 0 0) translate(-20 -20)">
        <path d="M3 8h16l11 12-11 12H3l11-12z" fill="#fff"/>
        <path d="M22 8h7l11 12-11 12h-7l11-12z" fill="#ffcb9e"/>
      </g>
      <text className="relay-name" y="117" textAnchor="middle" fontSize="21" fontWeight="710" fill="#182238" letterSpacing="-.8">DataRelay</text>
      <text className="map-label" y="139" textAnchor="middle" fontSize="14" fill="#617188">SQLite queue</text>
    </g>
  </svg>
}
