import type { ComponentProps } from 'react'
import { Icon, type IconName } from './icons'

type Props = ComponentProps<'button'> & {
  icon?: IconName
  variant?: 'primary' | 'secondary' | 'pause' | 'resume' | 'quiet' | 'icon'
  busy?: boolean
}

export function Action({icon,variant='secondary',busy,disabled,children,className='',...props}:Props) {
  return <button type="button" {...props} aria-busy={busy || undefined}
    disabled={disabled || busy} className={['action',variant,className].join(' ')}>
    {busy ? <span className="spinner" aria-hidden="true"/> : icon && <Icon name={icon}/>}
    {children}
  </button>
}
