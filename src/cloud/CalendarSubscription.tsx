import { useState } from 'react'
import { calendarUrl, cloudError } from './client'
import type { CloudClient } from './client'

export default function CalendarSubscription({ client, workspaceId }: { client: CloudClient; workspaceId: string }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function update(revoke: boolean) {
    if (busy) return
    if (!window.confirm(revoke
      ? 'לבטל את קישור היומן? יומן שכבר נוסף ל־Google יפסיק להתעדכן, אך עותקים שכבר הורדו עשויים להישאר.'
      : 'ליצור קישור פרטי ליומן? קישור קודם, אם קיים, יבוטל ויהיה צורך להוסיף את הקישור החדש ל־Google Calendar.')) return
    setBusy(true); setError(''); setNotice('')
    try {
      if (revoke) {
        const result = await client.rpc('sm_revoke_calendar_link', { p_workspace: workspaceId })
        if (result.error) throw result.error
        setUrl(''); setNotice('הקישור בוטל.')
      } else {
        const result = await client.rpc('sm_create_calendar_link', { p_workspace: workspaceId })
        if (result.error) throw result.error
        setUrl(calendarUrl(result.data)); setNotice('נוצר קישור פרטי. הוסף אותו ליומן באמצעות כתובת URL, לא באמצעות ייבוא קובץ.')
      }
    } catch (error) { setError(cloudError(error)) }
    finally { setBusy(false) }
  }

  return <details className="card workspace-settings">
    <summary>היומן האישי שלי — Google Calendar</summary>
    <p>רק המשמרות והסטטוסים האישיים שלך משבועות שפורסמו יופיעו ביומן. שעות המשמרות לפי שעון ישראל. עדכונים ב־Google עשויים להימשך מספר שעות.</p>
    <p>הקישור סודי: כל מי שמחזיק בו יכול לצפות באירועים שלך. אל תשתף אותו.</p>
    <div className="cloud-actions">
      <button className="button secondary" disabled={busy} onClick={() => update(false)}>יצירת / החלפת קישור ליומן</button>
      <button className="button secondary" disabled={busy} onClick={() => update(true)}>ביטול קישור ליומן</button>
    </div>
    {url && <div className="invite-row">
      <label>קישור פרטי ליומן<input readOnly dir="ltr" value={url} onFocus={(event) => event.target.select()} /></label>
      <p>ב־Google Calendar במחשב: ליד ״יומנים אחרים״ לחץ על + ← ״מכתובת URL״, הדבק את הקישור והוסף את היומן. לאחר מכן ניתן להציגו גם בטלפון.</p>
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="validation-message">{error}</p>}
  </details>
}
