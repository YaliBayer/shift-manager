import assert from 'node:assert/strict'
import test from 'node:test'
import { workerStatistics, statisticsRangeError } from '../src/worker-statistics.ts'

const workers = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
const day = { id: 'day', name: 'Day', start: '09:00', end: '17:00', activeDays: [0, 1, 6], requiredWorkers: 2 }
const night = { ...day, id: 'night', start: '20:00', end: '08:00' }
const group = { ...night, id: 'group', activeDays: [4], grouping: { startDay: 4, endDay: 0 } }
const week = '2026-11-15'

test('counts distinct actual assignments by start date with grouped shifts separate and explicit classification respected', () => {
  const override = { ...day, id: 'override', name: 'Looks like day', period: 'night' }
  const assignments = {
    '2026-11-08': { '6:night': ['a'], '4:group': ['a'] },
    [week]: { '0:day': ['a', 'a', 'b'], '1:night': ['a'], '4:group': ['a', 'b'],
      '6:night': ['a'], '0:override': ['b'], '3:day': ['a'], '0:removed': ['a'] },
    '2026-11-22': { '0:day': ['a'] },
  }
  const result = workerStatistics(workers, [day, night, group, override], assignments, {}, week, '2026-11-21')
  assert.deepEqual(result.get('a'), { day: 1, night: 2, grouped: 1, total: 4, leave: 0, holiday: 0, abroad: 0, daysOff: 0 })
  assert.deepEqual(result.get('b'), { day: 1, night: 1, grouped: 1, total: 3, leave: 0, holiday: 0, abroad: 0, daysOff: 0 })
  assert.equal(result.get('c').total, 0)
  assert.equal(workerStatistics(workers, [night], assignments, {}, '2026-11-21', '2026-11-21').get('a').night, 1)
  assert.equal(workerStatistics(workers, [night, group], assignments, {}, '2026-11-22', '2026-11-22').get('a').total, 0)
})

test('days off count only selected labels on inclusive dates and stay independent of assignments', () => {
  const status = (label) => ({ label, color: '#123456', note: '', blocksShifts: true })
  const statuses = {
    '2026-12-30': { a: status('חופש') },
    '2026-12-31': { a: status('חופש'), b: status('חג') },
    '2027-01-01': { a: status('חו״ל') },
    '2027-01-02': { a: status('חג') },
    '2027-01-03': { a: status('אילוץ') },
    '2027-01-04': { a: status('אפטר') },
    '2027-01-05': { a: status('קורס') },
    '2027-01-06': { a: status('חופש') },
  }
  const result = workerStatistics(workers, [day], {}, statuses, '2026-12-31', '2027-01-05')
  assert.deepEqual(result.get('a'), { day: 0, night: 0, grouped: 0, total: 0, leave: 1, holiday: 0, abroad: 0, daysOff: 1 })
  assert.equal(result.get('b').daysOff, 1)
  assert.equal(result.get('c').daysOff, 0)
})

test('Friday and Saturday are excluded from every days-off category, but Sunday and weekend shifts count', () => {
  for (const label of ['חופש', 'חג', 'חו״ל']) {
    const status = { label, color: '#123456', note: '', blocksShifts: true }
    const statuses = Object.fromEntries(['2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']
      .map((date) => [date, { a: status }]))
    const result = workerStatistics(workers, [night], { [week]: { '6:night': ['a'] } },
      statuses, '2026-11-19', '2026-11-22').get('a')
    assert.equal(result.daysOff, 2, label)
    assert.equal(result.leave + result.holiday + result.abroad, 2)
    assert.equal(result.night, 1)
  }
})

test('statistics reject invalid or reversed date ranges instead of displaying misleading zeros', () => {
  for (const [start, end] of [['', week], [week, ''], ['2026-02-30', week], ['2026-11-16', week], ['bad', week]]) {
    assert.ok(statisticsRangeError(start, end))
    assert.throws(() => workerStatistics(workers, [], {}, {}, start, end))
  }
  assert.equal(statisticsRangeError('2028-02-29', '2028-02-29'), null)
})
