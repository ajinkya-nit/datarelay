import { useRef, useState } from 'react'
import { Action } from './button'
import { Icon, StageIcon } from './icons'
import './walkthrough.css'

const steps = [
  {
    title: 'A customer buys a laptop',
    text: 'Product 101 has 50 units in both databases. Commit a sale to change the source stock to 49.',
    action: 'Commit sale'
  },
  {
    title: 'PostgreSQL records the change',
    text: 'The source now shows 49. PostgreSQL records the commit in its write-ahead log (WAL). DataRelay reads the change from that log.',
    action: 'Save to queue'
  },
  {
    title: 'SQLite saves the update',
    text: 'The update is safely on disk. Capture advances to the new log position (LSN). Delivery stays at the previous position until the destination commits.',
    action: 'Deliver update'
  },
  {
    title: 'The destination is offline',
    text: 'The destination still has 50 units. The queued update survives a restart. DataRelay waits between retries while capture can continue.',
    action: 'Reconnect and retry'
  },
  {
    title: 'Both databases show 49',
    text: 'The destination commits the update and a delivery marker together. A repeated attempt sees that marker and skips the write. The queue clears and both checkpoints match.',
    action: 'Start again'
  }
]

export function Walkthrough({label='Try a demo'}:{label?:string}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [step, setStep] = useState(0)
  const [outage, setOutage] = useState(false)
  const current = steps[step]
  const pending = step === 2 || step === 3
  const delivered = step === 4
  const offline = step === 3
  const capture = step >= 2 ? '0/120' : '0/100'
  const delivery = delivered ? '0/120' : '0/100'

  function reset() {
    setStep(0)
    setOutage(false)
  }

  function advance() {
    if (delivered) reset()
    else {
      if (step === 2) setOutage(false)
      setStep(step === 2 ? 4 : step + 1)
    }
  }

  return <>
    <Action icon="play" className="walkthrough-launch" onClick={() => {
      reset()
      dialog.current?.showModal()
    }}>{label}</Action>
    <dialog ref={dialog} className="walkthrough" aria-labelledby="walkthrough-title">
      <div className="walkthrough-header">
        <div>
          <h2 id="walkthrough-title">Follow a stock update</h2>
          <p>Simulation · Your live pipeline stays untouched</p>
        </div>
        <Action variant="icon" icon="close" aria-label="Close demo" onClick={() => dialog.current?.close()}/>
      </div>
      <div className="walkthrough-body">
        <div aria-live="polite" aria-atomic="true">
          <div className="walkthrough-path">
            <div className={'sample source '+(step === 1 ? 'active' : '')}>
              <StageIcon stage="source"/>
              <div><small>Source · PostgreSQL</small><strong>{step ? 49 : 50} in stock</strong></div>
            </div>
            <Icon name="forward"/>
            <div className={'sample queue '+(pending ? 'active' : '')}>
              <StageIcon stage="queue"/>
              <div><small>Queue · SQLite</small><strong>{pending ? 1 : 0} pending</strong></div>
            </div>
            <Icon name="forward"/>
            <div className={'sample destination '+(offline ? 'offline' : delivered ? 'active' : '')}>
              <StageIcon stage="destination"/>
              <div><small>{offline ? 'Destination · Offline' : 'Destination · PostgreSQL'}</small>
                <strong>{delivered ? 49 : 50} in stock</strong></div>
            </div>
          </div>
          <div className="walkthrough-positions">
            <span>Capture LSN <code>{capture}</code></span>
            <span>Delivery LSN <code>{delivery}</code></span>
            <span className={pending ? 'warning' : 'synced'}>
              <Icon name={pending ? 'latency' : 'check'}/>{pending ? 'Waiting for delivery' : 'Checkpoints match'}
            </span>
          </div>
          <div className="walkthrough-story">
            <h3>{current.title}</h3>
            <p>{current.text}</p>
          </div>
        </div>
        <div className="walkthrough-actions">
          <Action disabled={step === 0} onClick={() => setStep(delivered && !outage ? 2 : step - 1)}>Back</Action>
          {step === 2 && <Action variant="pause" icon="alert" onClick={() => {
            setOutage(true)
            setStep(3)
          }}>Simulate outage</Action>}
          <Action variant="primary" icon={delivered ? 'refresh' : 'forward'} onClick={advance}>{current.action}</Action>
        </div>
      </div>
    </dialog>
  </>
}
