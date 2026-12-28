import type { ReactNode } from 'react'

// A shared 24-unit grid keeps the controls legible at small sizes.
const glyphs = {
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

export function StageIcon({stage}:{stage:'source'|'queue'|'destination'}) {
  return <svg className="stage-icon" aria-hidden="true" viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    {stage==='source' && <>
      <path d="M10 16v30c0 11 38 11 38 0V16" fill="#caddff"/>
      <ellipse cx="29" cy="16" rx="19" ry="8" fill="#f6fbff"/>
      <path d="M10 26c0 11 38 11 38 0M10 36c0 11 38 11 38 0"/>
      <path d="M15 22v22" stroke="white" strokeWidth="3" opacity=".75"/>
      <circle cx="48" cy="45" r="12" fill="currentColor" stroke="#fff"/>
      <path d="M42 45h12m-5-5 5 5-5 5" stroke="#fff" strokeLinecap="round"/>
    </>}
    {stage==='queue' && <>
      <path d="m6 36 26 12 26-12v9L32 57 6 45Z" fill="#c3b6ff"/>
      <path d="m6 25 26 12 26-12v9L32 46 6 34Z" fill="#dcd5ff"/>
      <path d="m6 19 26-12 26 12-26 12Z" fill="#f4f0ff"/>
      <path d="M6 19v7l26 12 26-12v-7" fill="#e8e1ff"/>
      <path d="M32 31v7m0 1v7m0 2v9M21 19l10-5m1 10 10-5" strokeLinecap="round"/>
      <path d="M36 33l7-3m-7 11 7-3m-7 13 7-3" stroke="#fff" strokeWidth="3"/>
    </>}
    {stage==='destination' && <>
      <path d="M10 18 23 8h33L44 18Z" fill="#f4fffc"/>
      <path d="M44 18 56 8v34L44 52Z" fill="#9ee3d2"/>
      <rect x="10" y="18" width="34" height="34" rx="2" fill="#d1f6ea"/>
      <path d="M10 29h34M10 40h34M16 24h9m-9 11h9m-9 11h9" strokeLinecap="round"/>
      <circle cx="46" cy="46" r="12" fill="currentColor" stroke="#fff"/>
      <path d="m40 46 4 4 8-9" stroke="#fff" strokeWidth="2.6" strokeLinecap="round"/>
    </>}
  </svg>
}
