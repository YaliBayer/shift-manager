import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ScheduleData } from '../schedule-data'
import type { RequestKind } from '../requests'
import type { DailyStatus } from '../daily-status'

export type Role = 'manager' | 'member'
export type Member = {
  workspace_id: string
  user_id: string
  display_name: string
  email: string
  role: Role
  worker_id: string | null
}
export type Invite = { id: string; workspace_id: string; token: string; expires_at: string; revoked: boolean }
export type ShiftRequest = {
  id: string; workspace_id: string; user_id: string; worker_id: string; request_date: string
  kind: RequestKind; reason: string; status: 'pending' | 'approved' | 'denied' | 'cancelled'
  custom_status_id: string | null; custom_status: DailyStatus | null; assigned_shift_id: string | null
  decision_note: string; decided_by: string | null; created_at: string; decided_at: string | null
}
type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined }
type WorkspaceRow = { id: string; name: string; data: Json; revision: number; created_at: string; publishedWeeks: string[] }
type Table<T> = { Row: T; Insert: never; Update: never; Relationships: [] }
type Database = {
  public: {
    Tables: {
      sm_workspaces: Table<WorkspaceRow>
      sm_members: Table<Member>
      sm_invites: Table<Invite>
      sm_requests: Table<ShiftRequest>
    }
    Views: Record<string, never>
    Functions: {
      sm_get_workspace: { Args: { p_workspace: string }; Returns: WorkspaceRow }
      sm_create_workspace: { Args: { p_name: string }; Returns: string }
      sm_delete_workspace: { Args: { p_workspace: string }; Returns: undefined }
      sm_create_invite: { Args: { p_workspace: string }; Returns: Invite }
      sm_revoke_invite: { Args: { p_workspace: string; p_invite: string }; Returns: undefined }
      sm_join_workspace: { Args: { p_token: string }; Returns: string }
      sm_update_member: { Args: { p_workspace: string; p_user: string; p_role: Role; p_worker: string | null }; Returns: undefined }
      sm_save_workspace: { Args: { p_workspace: string; p_revision: number; p_data: ScheduleData }; Returns: WorkspaceRow }
      sm_publish_week: { Args: { p_workspace: string; p_week: string; p_revision: number }; Returns: WorkspaceRow }
      sm_submit_request: { Args: { p_workspace: string; p_date: string; p_kind: RequestKind; p_reason: string; p_custom_status_id?: string | null }; Returns: string }
      sm_decide_request: { Args: { p_request: string; p_decision: 'approved' | 'denied'; p_note: string; p_revision: number; p_shift_id?: string | null }; Returns: undefined }
      sm_revoke_request_approval: { Args: { p_request: string; p_revision: number }; Returns: undefined }
      sm_cancel_request: { Args: { p_request: string }; Returns: undefined }
      sm_create_calendar_link: { Args: { p_workspace: string }; Returns: string }
      sm_revoke_calendar_link: { Args: { p_workspace: string }; Returns: undefined }
    }
  }
}
const url = import.meta.env.VITE_SUPABASE_URL?.trim()
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
let configuredClient: SupabaseClient<Database> | null = null
let setupError = ''
if (url && key) {
  try { configuredClient = createClient<Database>(url, key) }
  catch { setupError = 'הגדרות Supabase אינן תקינות. בדוק את כתובת הפרויקט והמפתח הציבורי ובצע פריסה מחדש.' }
} else if (url || key) {
  setupError = 'חסר אחד ממשתני הסביבה: יש להגדיר גם כתובת Supabase וגם מפתח ציבורי.'
}
export const supabase = configuredClient
export const configurationError = setupError
export type CloudClient = NonNullable<typeof supabase>

export function calendarUrl(token: string) {
  if (!url || !/^[a-f0-9]{64}$/.test(token)) throw new Error('לא ניתן ליצור כתובת יומן תקינה.')
  const feed = new URL(`${url.replace(/\/$/, '')}/functions/v1/calendar`)
  feed.searchParams.set('token', token)
  return feed.toString()
}

const errors: Record<string, string> = {
  MANAGER_REQUIRED: 'הפעולה מותרת למנהלים בלבד. רענן כדי לעדכן את ההרשאות.',
  STALE_REVISION: 'מנהל אחר עדכן את הסידור. השינויים שלך לא נדרסו ולא נשמרו. ייצא גיבוי אם צריך, ואז טען מחדש.',
  INVALID_INVITE: 'קישור ההזמנה אינו תקין, פג תוקף או בוטל. בקש קישור חדש מהמנהל.',
  WORKER_LINK_REQUIRED: 'מנהל צריך לקשר את החשבון שלך לעובד לפני שליחת בקשות.',
  REQUEST_SHIFT_CONFLICT: 'יש משמרת שחופפת לתאריך המבוקש, כולל לילה או משמרת רצופה. הסר את השיבוץ ושמור את הסידור לפני האישור. נעילות לא הוסרו.',
  REQUEST_STATUS_CONFLICT: 'כבר קיים סטטוס בתא. הסר אותו ושמור לפני אישור הבקשה כדי לא לדרוס מידע.',
  APPROVED_REQUEST_PROTECTED: 'לא ניתן להסיר או לשנות סטטוס של בקשה מאושרת.',
  REQUEST_ALREADY_DECIDED: 'הבקשה כבר טופלה. רענן את הרשימה.',
  UNKNOWN_WORKER: 'העובד אינו קיים בסידור השמור. שמור את העובד או עדכן את קישור החשבון.',
  LAST_MANAGER: 'לא ניתן להסיר את הרשאת המנהל האחרון בסביבה.',
  WORKSPACE_NOT_FOUND: 'סביבת העבודה כבר אינה קיימת.',
  MEMBERSHIP_REQUIRED: 'אין לך הרשאה לסביבה זו.',
  REQUEST_NOT_APPROVED_CONSTRAINT: 'ניתן לבטל אישור רק של בקשת אילוץ מאושרת. רענן את הרשימה.',
  REQUEST_NOT_APPROVED: 'ניתן לבטל אישור רק של בקשה מאושרת. רענן את הרשימה.',
  REQUEST_NOT_PENDING: 'ניתן לבטל רק בקשה שעדיין ממתינה. רענן את הרשימה.',
  REQUEST_OWNER_REQUIRED: 'ניתן לבטל רק בקשה שלך בסביבה שבה אתה חבר.',
  REQUEST_STATUS_CHANGED: 'הסטטוס בתאריך השתנה ואינו שייך לאישור זה. לא הוסר מידע; יש לבדוק את התא.',
  INVALID_WEEK: 'ניתן לפרסם רק שבוע שמתחיל ביום ראשון.',
  INVALID_CUSTOM_STATUS: 'הסטטוס המותאם אינו זמין. רענן ובחר סטטוס שמור מהרשימה.',
  REQUEST_SHIFT_REQUIRED: 'יש לבחור משמרת תואמת לאישור הבקשה.',
  REQUEST_SHIFT_MISMATCH: 'המשמרת אינה תואמת לתאריך או לסוג המשמרת המבוקש.',
  REQUEST_SHIFT_FULL: 'המשמרת כבר מלאה. לא הוסר או הוחלף אף עובד.',
  REQUEST_WORKER_INELIGIBLE: 'העובד אינו מורשה למשמרת זו לפי רשימת העובדים או הרשאות יום/לילה.',
  REQUEST_WORKER_UNAVAILABLE: 'העובד אינו זמין באחד הימים שהמשמרת מכסה.',
  REQUEST_DAILY_STATUS: 'קיים סטטוס חוסם באחד התאריכים שהמשמרת מכסה.',
  REQUEST_OVERLAP: 'קיימת חפיפה עם משמרת אחרת של העובד.',
  REQUEST_REST: 'השיבוץ מפר את המנוחה המחייבת אחרי לילה או משמרת רצופה.',
  REQUEST_LIMIT: 'העובד הגיע למכסת המשמרות בשבוע.',
}

export function cloudError(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error)
  for (const [code, text] of Object.entries(errors)) if (message.includes(code)) return text
  if ((message.includes('sm_submit_request') || message.includes('sm_decide_request')) && message.includes('schema cache')) {
    return 'סוגי הבקשות החדשים טרם הותקנו. יש להריץ את קובץ ההגירה 202611220001_request_options.sql ב־Supabase.'
  }
  if (message.toLowerCase().includes('email rate limit exceeded')) {
    return 'נשלחו יותר מדי הודעות אימות בזמן קצר. יש להמתין ולנסות שוב, או להגדיר ספק SMTP ב־Supabase.'
  }
  if (message.includes('sm_delete_workspace') && message.includes('schema cache')) {
    return 'פונקציית המחיקה עדיין לא הותקנה ב־Supabase. יש להריץ את קובץ ההגירה 202611190003_delete_workspace.sql.'
  }
  if ((message.includes('sm_publish_week') || message.includes('publishedWeeks')) && message.includes('schema cache')) {
    return 'פרסום שבועי עדיין לא הותקן ב־Supabase. יש להריץ את קובץ ההגירה 202611200001_week_publishing.sql.'
  }
  if (message.includes('sm_active_request')) return 'כבר קיימת בקשה ממתינה או מאושרת לתאריך זה.'
  if (message.includes('sm_members_workspace_id_worker_id_key')) return 'העובד כבר מקושר לחשבון אחר.'
  return `הפעולה נכשלה: ${message}`
}

export function invitationUrl(token: string) {
  const url = new URL(window.location.origin + window.location.pathname)
  url.searchParams.set('invite', token)
  return url.toString()
}
