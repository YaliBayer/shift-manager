import { calendarHandler } from './handler.ts'

const url = Deno.env.get('SUPABASE_URL')
const key = Deno.env.get('SUPABASE_ANON_KEY')
if (!url || !key) throw new Error('Missing Supabase environment settings')
Deno.serve(calendarHandler(url, key))
