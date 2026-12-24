import { useEffect, useState } from 'react'
import { sizeText, type BigItem } from '../../../shared/big-items'
import './disk-biggest.css'

/**
 * Settings → Advanced → Disk: the biggest things left after a clean-up, each with why it is still there. Only
 * another app's cache has a Delete button: Superagent never deletes those by itself.
 */
export function DiskBiggest({
  measuring,
  onMeasured
}: {
  measuring: boolean
  onMeasured: () => void
}): React.JSX.Element | null {
  const [items, setItems] = useState<BigItem[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<{ id: string; text: string } | null>(null)
  useEffect(() => {
    void window.cove.diskBiggest?.().then((b) => b && setItems(b.items))
  }, [])
  useEffect(
    () =>
      window.cove.onDiskBiggest?.((b) => {
        setItems(b.items)
        onMeasured()
      }),
    [onMeasured]
  )
  if (!items?.length && !said && !measuring) return null
  const remove = async (i: BigItem): Promise<void> => {
    setBusy(i.id)
    setSaid(null)
    const r = await window.cove.diskDeleteCache(i.id)
    setBusy(null)
    setSaid({ id: r.ok ? '' : i.id, text: r.text })
  }
  return (
    <div className="disk-biggest" data-testid="disk-biggest" aria-busy={measuring}>
      <div className="disk-kept-head">
        Biggest things left{measuring ? ' · measuring…' : ''}
      </div>
      <ul className="disk-biggest-list">
        {items?.map((i) => (
          <li key={i.id} className="disk-biggest-row" title={i.path}>
            <span className="disk-biggest-text">
              <span className="disk-biggest-title">{i.title}</span>
              <span className={`disk-biggest-detail${said?.id === i.id ? ' refused' : ''}`} role={said?.id === i.id ? 'status' : undefined}>
                {said?.id === i.id ? said.text : i.detail}
              </span>
            </span>
            <span className="disk-biggest-size">{sizeText(i.bytes)}</span>
            <span className="disk-biggest-act">
              {i.canDelete && (
                <button
                  className="storage-clear"
                  disabled={busy !== null}
                  aria-label={`Delete ${i.title}, ${sizeText(i.bytes)}`}
                  onClick={() => void remove(i)}
                >
                  {busy === i.id ? 'Deleting…' : 'Delete'}
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {said && !said.id && (
        <div className="disk-biggest-said" role="status">
          {said.text}
        </div>
      )}
    </div>
  )
}
