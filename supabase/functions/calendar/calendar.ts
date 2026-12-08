type CalendarEvent = {
  uid: string; summary: string; stamp: string; start: string; end: string; allDay: boolean
}
type CalendarFeed = { name: string; events: CalendarEvent[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseFeed(value: unknown): CalendarFeed {
  if (!isRecord(value) || typeof value.name !== 'string' || !Array.isArray(value.events)) throw new Error('Invalid calendar feed')
  const events = value.events.map((event): CalendarEvent => {
    if (!isRecord(event) || typeof event.uid !== 'string' || !/^[a-f0-9]{32}@shift-manager$/.test(event.uid) ||
      typeof event.summary !== 'string' || typeof event.allDay !== 'boolean' ||
      typeof event.stamp !== 'string' || !/^\d{8}T\d{6}Z$/.test(event.stamp) ||
      typeof event.start !== 'string' || typeof event.end !== 'string') throw new Error('Invalid calendar event')
    const format = event.allDay ? /^\d{8}$/ : /^\d{8}T\d{6}Z$/
    if (!format.test(event.start) || !format.test(event.end) || event.end <= event.start) throw new Error('Invalid calendar dates')
    return { uid: event.uid, summary: event.summary, allDay: event.allDay, stamp: event.stamp, start: event.start, end: event.end }
  })
  return { name: value.name, events }
}

function text(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,')
}

function fold(line: string) {
  const encoder = new TextEncoder()
  let result = '', length = 0
  for (const character of line) {
    const bytes = encoder.encode(character).length
    if (length + bytes > 75) { result += '\r\n '; length = 1 }
    result += character
    length += bytes
  }
  return result
}

export function renderCalendar(feed: CalendarFeed): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Shift Manager//Personal Calendar//EN',
    'CALSCALE:GREGORIAN', `X-WR-CALNAME:${text(feed.name)}`, 'X-WR-TIMEZONE:Asia/Jerusalem']
  for (const event of feed.events) {
    const type = event.allDay ? ';VALUE=DATE' : ''
    lines.push('BEGIN:VEVENT', `UID:${event.uid}`, `DTSTAMP:${event.stamp}`, `LAST-MODIFIED:${event.stamp}`,
      `DTSTART${type}:${event.start}`, `DTEND${type}:${event.end}`, `SUMMARY:${text(event.summary)}`, 'END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  return lines.map(fold).join('\r\n') + '\r\n'
}
