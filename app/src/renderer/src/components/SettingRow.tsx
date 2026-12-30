import { useContext } from 'react'
import { AbsentSetting } from '../lib/setting-landing'
import {
  settingDef,
  settingMark,
  type SettingIconName,
  type SettingId
} from '../lib/settings-index'
import './setting-row.css'
import { SettingIcon } from './SettingIcon'

export { SettingIcon }

/**
 * A setting's row and its icon. The icons (SettingIcon.tsx) are one family with the page list's
 * (SettingsNavIcon.tsx): lines in the text colour on a 20x20 grid, 1.5 wide, drawn at 16px.
 */

export function AbsentNote({ at }: { at: SettingId | null }): React.JSX.Element | null {
  const a = useContext(AbsentSetting)
  if (!a || a.at !== at) return null
  return (
    <span className="setting-absent" role="status">
      {a.text}
    </span>
  )
}

/**
 * One setting. Its title, line and icon come from lib/settings-index.ts by its id; `desc` replaces the
 * line where it changes with the setting's state. A row that is data and not a setting of its own
 * (one per project) gives its own title and icon.
 */
export function Row({
  id,
  icon,
  title,
  desc,
  stacked,
  children
}: (
  | { id: SettingId; icon?: undefined; title?: string; desc?: string }
  | { id?: undefined; icon: SettingIconName; title: string; desc: string }
) & {
  /** The control goes under the words, at full width: for one too big to sit beside them. */
  stacked?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const d = id && settingDef(id)
  return (
    <div className={`settings-row${stacked ? ' stacked' : ''}`} {...(id ? settingMark(id) : null)}>
      <div className="settings-label">
        <SettingIcon name={d ? d.icon : icon!} />
        <strong>{title ?? (d && d.title)}</strong>
        <span>{desc ?? (d && d.desc)}</span>
        {id && <AbsentNote at={id} />}
      </div>
      {children}
    </div>
  )
}
