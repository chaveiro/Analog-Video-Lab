import { useState } from 'react'

/**
 * The app's status messages: a card that slides up from the bottom of the window over everything, shows the message
 * with a time bar running out (paused while the pointer is over it), then slides away; × closes it at once. One per
 * message: the app remounts it (`key`) for each new one; the same message again (a new `id`) shows it again with the
 * time bar restarted.
 */
export function StatusToast({ message, id }: { message: string; id: number }) {
  const [state, setState] = useState<'shown' | 'leaving' | 'gone'>('shown')
  const [shownId, setShownId] = useState(id)
  if (id !== shownId) {
    setShownId(id)
    setState('shown')
  }
  if (state === 'gone' || !message) return null
  return <div className={`status-toast${state === 'leaving' ? ' leaving' : ''}`} role="status" aria-live="polite"
    // Its own slide-out ended (not the time bar's, which bubbles here too): gone.
    onAnimationEnd={(event) => { if (event.target === event.currentTarget && state === 'leaving') setState('gone') }}>
    <i className="status-dot" aria-hidden="true" />
    <span className="status-message">{message}</span>
    <button className="status-close" aria-label="Close the message" title="Close" onClick={() => setState('leaving')}>×</button>
    <span key={id} className="status-timer" aria-hidden="true" onAnimationEnd={() => setState('leaving')} />
  </div>
}
