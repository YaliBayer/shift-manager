import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { parseFeed, renderCalendar } from '../supabase/functions/calendar/calendar.ts'
import { calendarHandler } from '../supabase/functions/calendar/handler.ts'

test('calendar subscriptions export only the bound worker and published snapshots, with revocation and timezone handling', async () => {
  const db = new PGlite()
  const manager = '00000000-0000-4000-8000-000000000001'
  const employee = '00000000-0000-4000-8000-000000000002'
  const outsider = '00000000-0000-4000-8000-000000000003'
  const week = '2026-11-15'
  const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0].result
  const login = async (id) => {
    await db.exec('reset role')
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({
      sub: id, email: `${id}@example.test`, user_metadata: { display_name: 'Test' },
    })])
    await db.exec('set role authenticated')
  }
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select (nullif(current_setting('request.jwt.claims', true), '')::jsonb->>'sub')::uuid
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select nullif(current_setting('request.jwt.claims', true), '')::jsonb
      $$;
      grant usage on schema auth to anon, authenticated;
      grant execute on function auth.uid(), auth.jwt() to anon, authenticated;
      insert into auth.users values ('${manager}'), ('${employee}'), ('${outsider}');
    `)
    for (const migration of [
      '202611190001_workspaces.sql', '202611190002_constraint_privacy.sql',
      '202611190003_delete_workspace.sql', '202611200001_week_publishing.sql',
      '202611220001_request_options.sql', '202612080001_request_cancellation.sql',
      '202612080002_calendar_subscriptions.sql',
    ]) await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'))
    await login(manager)
    const workspace = await scalar("select public.sm_create_workspace('Team') as result")
    const worker = { id: 'a', name: 'A', role: '', phone: '', maxShifts: 5, preferredDays: [], excludedDays: [] }
    const shift = { id: 'night', name: 'Night', start: '20:00', end: '09:00', requiredWorkers: 2, activeDays: [0] }
    const group = { ...shift, id: 'group', name: 'Weekend', start: '18:00', activeDays: [4], grouping: { startDay: 4, endDay: 0 } }
    const data = {
      workers: [worker, { ...worker, id: 'b' }], shifts: [shift, group],
      assignments: { [week]: { '0:night': ['a', 'b'], '1:night': ['b'], '4:group': ['a'] },
        '2026-11-22': { '0:night': ['a'] } },
      lockedSlots: {}, customStatuses: [],
      dailyStatuses: { '2026-11-16': {
        a: { label: 'Leave', note: 'Private note', color: '#123456', blocksShifts: false },
        b: { label: 'Coworker only', note: '', color: '#123456', blocksShifts: false },
      } },
    }
    const state = () => scalar('select public.sm_get_workspace($1) as result', [workspace])
    const save = async () => scalar('select public.sm_save_workspace($1,$2,$3) as result', [workspace, (await state()).revision, data])
    const publish = async (date = week) => scalar('select public.sm_publish_week($1,$2,$3) as result', [workspace, date, (await state()).revision])
    const feed = (token) => scalar('select public.sm_calendar_feed($1) as result', [token])
    await save()
    const invite = await scalar('select public.sm_create_invite($1) as result', [workspace])
    await login(employee)
    await scalar('select public.sm_join_workspace($1) as result', [invite.token])
    await assert.rejects(() => scalar('select public.sm_create_calendar_link($1) as result', [workspace]), /WORKER_LINK_REQUIRED/)
    await login(manager)
    await scalar("select public.sm_update_member($1,$2,'member','a') as result", [workspace, employee])
    await login(employee)
    const token = await scalar('select public.sm_create_calendar_link($1) as result', [workspace])
    assert.match(token, /^[a-f0-9]{64}$/)
    assert.deepEqual((await feed(token)).events, [])
    await assert.rejects(() => db.query('select * from shift_private.calendar_subscriptions'), /permission denied/)
    await login(manager)
    await publish()
    await db.exec('reset role; set role anon')
    const published = parseFeed(await feed(token))
    assert.equal(published.events.length, 3)
    const night = published.events.find((event) => event.summary === 'Night')
    assert.equal(night.start, '20261115T180000Z')
    assert.equal(night.end, '20261116T070000Z')
    const grouped = published.events.find((event) => event.summary === 'Weekend')
    assert.equal(grouped.start, '20261119T160000Z')
    assert.equal(grouped.end, '20261122T070000Z')
    const leave = published.events.find((event) => event.summary === 'Leave')
    assert.equal(leave.start, '20261116')
    assert.equal(leave.end, '20261117')
    assert.ok(!JSON.stringify(published).includes('Private note'))
    assert.ok(!JSON.stringify(published).includes('Coworker'))
    assert.equal(await feed('0'.repeat(64)), null)
    await assert.rejects(() => scalar('select public.sm_create_calendar_link($1) as result', [workspace]), /permission denied/)
    await login(manager)
    data.shifts[0].name = 'Changed'
    data.assignments[week]['4:group'] = []
    data.dailyStatuses = {}
    await save()
    assert.deepEqual(await feed(token), published)
    await publish()
    const changed = await feed(token)
    assert.equal(changed.events.length, 1)
    assert.equal(changed.events[0].uid, night.uid)
    assert.equal(changed.events[0].summary, 'Changed')
    data.assignments['2026-06-07'] = { '0:night': ['a'] }
    await save(); await publish('2026-06-07')
    assert.equal((await feed(token)).events.find((event) => event.start.startsWith('20260607')).start, '20260607T170000Z')
    await login(outsider)
    await assert.rejects(() => scalar('select public.sm_create_calendar_link($1) as result', [workspace]), /WORKER_LINK_REQUIRED/)
    await assert.rejects(() => scalar('select public.sm_revoke_calendar_link($1) as result', [workspace]), /MEMBERSHIP_REQUIRED/)
    await login(employee)
    const replacement = await scalar('select public.sm_create_calendar_link($1) as result', [workspace])
    assert.equal(await feed(token), null)
    assert.ok(await feed(replacement))
    await scalar('select public.sm_revoke_calendar_link($1) as result', [workspace])
    assert.equal(await feed(replacement), null)
    const relinked = await scalar('select public.sm_create_calendar_link($1) as result', [workspace])
    await login(manager)
    await scalar("select public.sm_update_member($1,$2,'member','b') as result", [workspace, employee])
    await scalar("select public.sm_update_member($1,$2,'member','a') as result", [workspace, employee])
    assert.equal(await feed(relinked), null)
    await login(employee)
    const deleted = await scalar('select public.sm_create_calendar_link($1) as result', [workspace])
    await login(manager)
    await scalar('select public.sm_delete_workspace($1) as result', [workspace])
    assert.equal(await feed(deleted), null)
  } finally { await db.close() }
})

test('ICS output escapes content, folds UTF-8 lines and uses exclusive all-day ends', async () => {
  const event = { uid: `${'a'.repeat(32)}@shift-manager`, summary: 'חופש'.repeat(40) + ',;\\\r\nEND:VEVENT',
    stamp: '20261208T100000Z', start: '20261209', end: '20261210', allDay: true }
  const feed = parseFeed({ name: 'My calendar', events: [event] })
  const calendar = renderCalendar(feed)
  assert.ok(calendar.endsWith('\r\n'))
  assert.ok(calendar.includes('DTSTART;VALUE=DATE:20261209\r\nDTEND;VALUE=DATE:20261210'))
  assert.equal(calendar.split('\r\nEND:VEVENT\r\n').length, 2)
  assert.ok(calendar.replace(/\r\n /g, '').includes('\\,\\;\\\\\\nEND:VEVENT'))
  for (const line of calendar.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75)
  assert.throws(() => parseFeed({ name: '', events: [{ ...event, start: 'injected\r\n' }] }))
})

test('public calendar endpoint rejects invalid links and never returns success on backend errors', async () => {
  const token = 'a'.repeat(64)
  let calls = 0
  const handler = calendarHandler('https://example.test', 'anon-key', async (_url, init) => {
    calls++
    assert.deepEqual(JSON.parse(init.body), { p_token: token })
    return Response.json({ name: 'Team', events: [] })
  })
  assert.equal((await handler(new Request('https://example.test/calendar'))).status, 404)
  assert.equal(calls, 0)
  const url = `https://example.test/calendar?token=${token}`
  assert.equal((await handler(new Request(url, { method: 'POST' }))).status, 405)
  const result = await handler(new Request(url))
  assert.equal(result.status, 200)
  assert.match(result.headers.get('Content-Type'), /text\/calendar/)
  assert.equal(result.headers.get('Cache-Control'), 'private, no-store')
  assert.match(await result.text(), /BEGIN:VCALENDAR/)
  assert.equal(await (await handler(new Request(url, { method: 'HEAD' }))).text(), '')
  const revoked = calendarHandler('https://example.test', 'key', async () => Response.json(null))
  assert.equal((await revoked(new Request(url))).status, 404)
  const failed = calendarHandler('https://example.test', 'key', async () => new Response('error', { status: 500 }))
  assert.equal((await failed(new Request(url))).status, 503)
})
