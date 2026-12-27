import type { ReactNode } from 'react'

// A shared 24-unit grid keeps the controls legible at small sizes.
const glyphs = {
  query: <path d="m4 6 6 6-6 6m9 0h7"/>,
  edit: <path d="m4 15 12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1zM14 5l5 5M4 15l5 5"/>,
  branch: <><circle cx="6" cy="5" r="2.5"/><circle cx="18" cy="5" r="2.5"/><circle cx="12" cy="19" r="2.5"/><path d="M6 8v1q0 3 3 3h6q3 0 3-3V8m-6 4v4"/></>,
  queue: <path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/>,
  expand: <path d="M8 4H4v4m12-4h4v4M4 16v4h4m8 0h4v-4"/>,
  shrink: <path d="M4 8h4V4m12 4h-4V4M4 16h4v4m12-4h-4v4"/>,
  join: <><circle cx="9" cy="12" r="7"/><circle cx="15" cy="12" r="7"/><path d="M12 6a7 7 0 0 1 0 12 7 7 0 0 1 0-12Z" fill="currentColor" opacity=".45"/></>,
  overview: <><path d="M3 4h8v7H3zM14 4h7v4h-7zM3 14h8v6H3zM14 11h7v9h-7z"/><path d="M5 16h4M16 17v-3" opacity=".55"/></>,
  activity: <><path d="M2 13h5l3-8 4 14 3-8h5"/><circle cx="21" cy="11" r="2" fill="currentColor" stroke="none"/></>,
  settings: <><path d="M3 6h3m5 0h10M3 12h10m5 0h3M3 18h5m5 0h8"/><circle cx="8.5" cy="6" r="2.5"/><circle cx="15.5" cy="12" r="2.5"/><circle cx="10.5" cy="18" r="2.5"/></>,
  pipeline: <><path d="M7 7h7a3 3 0 0 1 0 6H9a2 2 0 0 0 0 4h8"/><rect x="2.5" y="4.5" width="5" height="5" rx="1.5"/><rect x="17" y="14.5" width="5" height="5" rx="1.5"/></>,
  exit: <path d="M11 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6M9 12h12m-5-5 5 5-5 5"/>,
  menu: <path d="M3 5h18M3 12h13M3 19h18"/>,
  close: <path d="m5 5 14 14M5 19 19 5"/>,
  add: <path d="M12 4v16M4 12h16"/>,
  next: <path d="m9 5 7 7-7 7"/>,
  forward: <path d="M3 12h17m-6-6 6 6-6 6"/>,
  pause: <path stroke="none" fill="currentColor" d="M5 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Zm10 0h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z"/>,
  play: <path fill="currentColor" d="m6 4 14 8-14 8z"/>,
  refresh: <path d="M20 9a8.5 8.5 0 0 0-15-2L3 10m0-6v6h6m-5 5a8.5 8.5 0 0 0 15 2l2-3m0 6v-6h-6"/>,
  search: <><circle cx="10" cy="10" r="6.8"/><path d="m15 15 6 6"/></>,
  check: <><circle cx="12" cy="12" r="9.5"/><path d="m7.5 12.5 3 3 6-7"/></>,
  alert: <path d="m11 3-9 16a1.4 1.4 0 0 0 1.4 2h17.2a1.4 1.4 0 0 0 1.4-2L13 3a1.2 1.2 0 0 0-2 0ZM12 9v5m0 3v.1"/>,
  delivered: <><path d="M2 5h9v5H2zM2 14h9v5H2zM15 12h7m-3-3 3 3-3 3"/><path d="M4.5 7.5h4m-4 9h4" opacity=".6"/></>,
  latency: <><path d="M9 2h6m-3 0v3m6 2 2-2M3 15h3M2 11h4"/><path d="M6 8a8 8 0 1 1 1 10M12 9v4l3 2"/></>,
  wal: <><path d="M5 3h10l4 4v14H5zM15 3v5h4M8 11h8m-8 3h8m-8 3h5"/><path d="M2 6v12" opacity=".6"/></>,
  retry: <><path d="M18 8a7.5 7.5 0 1 0 1 7M18 3v5h-5"/><path d="M9 12h6m-3-3v6" opacity=".65"/></>,
  info: <><circle cx="12" cy="12" r="9.5"/><path d="M12 11v5m0-9v.2"/></>,
  restore: <><path d="M4 11a8 8 0 1 1 2 6M4 5v6h6M12 8v5l3 2"/></>
} satisfies Record<string,ReactNode>

export type IconName = keyof typeof glyphs

export function Icon({name}:{name:IconName}) {
  return <svg className="glyph" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinejoin="round" strokeLinecap="round">{glyphs[name]}</svg>
}

export function StageIcon({stage,kind}:{stage:'source'|'queue'|'destination';kind?:string}) {
  const stack = stage === 'queue' || kind === 'redis'
  return <svg className={'stage-icon '+(kind??stage)} aria-hidden="true" viewBox="0 0 48 48" fill="currentColor">
    {stack ? <>
      {[14,7,0].map(y=><g key={y} transform={'translate(0 '+y+')'}>
        <path d="M3 14v4q0 1 2 2l17 8q2 1 4 0l17-8q2-1 2-2v-4Z" style={{filter:'brightness(.78)'}}/>
        <path d="m5 12 17-8q2-1 4 0l17 8q4 2 0 4l-17 8q-2 1-4 0L5 16q-4-2 0-4"/>
      </g>)}
      {kind==='redis' ? <path fill="white" d="m15 11 3-1 1-2 2 2 4 1-4 1-2 2-1-2zm9 5 6-3 6 3-6 3zM11 16q5-4 10 0-5 4-10 0"/> :
        <path stroke="white" strokeWidth="2.4" strokeLinecap="round" d="m16 14 7-3m2 6 7-3"/>}
    </> : kind==='elasticsearch' ?
      <path d="M6 16a20 20 0 0 1 34 0H6m0 4h26v8H6zm0 12h34a20 20 0 0 1-34 0"/> :
      <>
        <ellipse cx="24" cy="10" rx="17" ry="7"/>
        {[0,10,20].map(y=><path key={y} transform={'translate(0 '+y+')'} d="M7 14c7 7 27 7 34 0v4c0 10-34 10-34 0z"/>)}
      </>}
  </svg>
}
