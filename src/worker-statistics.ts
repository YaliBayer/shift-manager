import { shiftPeriod, weekOccurrences } from './scheduling.ts'
import type { AssignmentsByWeek, ShiftTemplate, Worker } from './scheduling'
import type { DailyStatuses } from './daily-status'

export type WorkerStatistics = {
  day: number
  night: number
  grouped: number
  total: number
  leave: number
  holiday: number
  abroad: number
  daysOff: number
}

export function statisticsRangeError(start: string, end: string): string | null {
  const valid = (value: string) => {
    const date = new Date(`${value}T00:00:00Z`)
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value
  }
  if (!valid(start) || !valid(end)) return 'יש לבחור תאריך התחלה ותאריך סיום תקינים.'
  return start > end ? 'תאריך הסיום חייב להיות זהה לתאריך ההתחלה או מאוחר ממנו.' : null
}

export function workerStatistics(
  workers: Worker[], shifts: ShiftTemplate[], assignments: AssignmentsByWeek,
  statuses: DailyStatuses, start: string, end: string,
): Map<string, WorkerStatistics> {
  const error = statisticsRangeError(start, end)
  if (error) throw new Error(error)
  const result = new Map<string, WorkerStatistics>(workers.map((worker) => [worker.id, {
    day: 0, night: 0, grouped: 0, total: 0, leave: 0, holiday: 0, abroad: 0, daysOff: 0,
  }]))
  for (const week of Object.keys(assignments)) {
    for (const occurrence of weekOccurrences(week, shifts)) {
      const date = new Date(occurrence.start * 60000).toISOString().slice(0, 10)
      if (date < start || date > end) continue
      for (const id of new Set(assignments[week][occurrence.key] ?? [])) {
        const stats = result.get(id)
        if (!stats) continue
        stats[occurrence.shift.grouping ? 'grouped' : shiftPeriod(occurrence.shift)]++
        stats.total++
      }
    }
  }
  for (const [date, entries] of Object.entries(statuses)) {
    if (date < start || date > end) continue
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
    if (weekday === 5 || weekday === 6) continue
    for (const [id, status] of Object.entries(entries)) {
      const stats = result.get(id)
      if (!stats) continue
      const category = status.label === 'חופש' ? 'leave' : status.label === 'חג' ? 'holiday' : status.label === 'חו״ל' ? 'abroad' : null
      if (category) { stats[category]++; stats.daysOff++ }
    }
  }
  return result
}
