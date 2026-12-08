import { parseFeed, renderCalendar } from './calendar.ts'

export function calendarHandler(projectUrl: string, anonKey: string, requestFetch: typeof fetch = fetch) {
  return async (request: Request): Promise<Response> => {
    const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405, headers: { ...headers, Allow: 'GET, HEAD' } })
    const token = new URL(request.url).searchParams.get('token')
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return new Response('Calendar not found', { status: 404, headers })
    try {
      const result = await requestFetch(`${projectUrl}/rest/v1/rpc/sm_calendar_feed`, {
        method: 'POST',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_token: token }),
        signal: AbortSignal.timeout(10000),
      })
      if (!result.ok) {
        console.error('Calendar RPC failed', result.status)
        return new Response('Calendar temporarily unavailable', { status: 503, headers })
      }
      const data: unknown = await result.json()
      if (data === null) return new Response('Calendar not found', { status: 404, headers })
      const calendar = renderCalendar(parseFeed(data))
      return new Response(request.method === 'HEAD' ? null : calendar, {
        headers: { ...headers, 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="shifts.ics"' },
      })
    } catch {
      // Do not log request URLs or provider errors: they can contain the private token.
      console.error('Calendar generation failed')
      return new Response('Calendar temporarily unavailable', { status: 503, headers })
    }
  }
}
