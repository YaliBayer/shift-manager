import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('request cancellation enforces ownership, pending state and safe reversal of every approval kind', async () => {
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
    ]) await db.exec(await readFile(new URL(`../supabase/migrations/${migration}`, import.meta.url), 'utf8'))

    for (const kind of ['constraint', 'holiday', 'leave', 'custom', 'day_shift', 'night_shift']) {
      await login(manager)
      const workspace = await scalar("select public.sm_create_workspace('Cancellation') as result")
      const state = () => scalar('select public.sm_get_workspace($1) as result', [workspace])
      const worker = { id: 'a', name: 'A', role: '', phone: '', maxShifts: 5, preferredDays: [], excludedDays: [] }
      const shift = { id: 'shift', name: 'Shift', start: kind === 'night_shift' ? '20:00' : '09:00', end: '17:00', requiredWorkers: 2, activeDays: [0] }
      const data = {
        workers: [worker, { ...worker, id: 'b' }], shifts: [shift],
        assignments: { [week]: { '0:shift': ['b'] } }, lockedSlots: { [week]: ['0:shift'] },
        dailyStatuses: {}, customStatuses: [{ id: 'office', label: 'Office', color: '#123456', blocksShifts: false, note: '' }],
      }
      await scalar('select public.sm_save_workspace($1,0,$2) as result', [workspace, data])
      const invite = await scalar('select public.sm_create_invite($1) as result', [workspace])
      await login(employee)
      await scalar('select public.sm_join_workspace($1) as result', [invite.token])
      await login(manager)
      await scalar("select public.sm_update_member($1,$2,'member','a') as result", [workspace, employee])
      await scalar('select public.sm_publish_week($1,$2,$3) as result', [workspace, week, (await state()).revision])
      const submit = () => scalar('select public.sm_submit_request($1,$2,$3,$4,$5) as result',
        [workspace, week, kind, '', kind === 'custom' ? 'office' : null])

      await login(employee)
      const withdrawn = await submit()
      await login(outsider)
      await assert.rejects(() => scalar('select public.sm_cancel_request($1) as result', [withdrawn]), /REQUEST_OWNER_REQUIRED/)
      await login(manager)
      await assert.rejects(() => scalar('select public.sm_cancel_request($1) as result', [withdrawn]), /REQUEST_OWNER_REQUIRED/)
      const beforeWithdrawal = await state()
      await login(employee)
      await scalar('select public.sm_cancel_request($1) as result', [withdrawn])
      assert.equal(await scalar('select status as result from public.sm_requests where id = $1', [withdrawn]), 'cancelled')
      await assert.rejects(() => scalar('select public.sm_cancel_request($1) as result', [withdrawn]), /REQUEST_NOT_PENDING/)
      const request = await submit()
      await login(manager)
      assert.deepEqual(await state(), beforeWithdrawal)
      await assert.rejects(() => scalar("select public.sm_decide_request($1,'approved','',$2,$3) as result",
        [withdrawn, beforeWithdrawal.revision, null]), /REQUEST_ALREADY_DECIDED/)
      const shiftRequest = kind.endsWith('_shift')
      await scalar("select public.sm_decide_request($1,'approved','',$2,$3) as result",
        [request, (await state()).revision, shiftRequest ? 'shift' : null])
      const approved = await state()
      await login(employee)
      await assert.rejects(() => scalar('select public.sm_cancel_request($1) as result', [request]), /REQUEST_NOT_PENDING/)
      await assert.rejects(() => scalar('select public.sm_revoke_request_approval($1,$2) as result',
        [request, approved.revision]), /MANAGER_REQUIRED/)
      await login(manager)
      await assert.rejects(() => scalar('select public.sm_revoke_request_approval($1,$2) as result',
        [request, approved.revision - 1]), /STALE_REVISION/)
      await scalar('select public.sm_revoke_request_approval($1,$2) as result', [request, approved.revision])
      const after = await state()
      assert.deepEqual(after.data, data, kind)
      assert.equal(after.revision, approved.revision + 1)
      const row = (await db.query('select * from public.sm_requests where id = $1', [request])).rows[0]
      assert.equal(row.status, 'pending')
      assert.equal(row.assigned_shift_id, null)
      assert.equal(row.decided_by, null)
      assert.equal(row.decided_at, null)
      await assert.rejects(() => scalar('select public.sm_revoke_request_approval($1,$2) as result',
        [request, after.revision]), /REQUEST_NOT_APPROVED/)

      if (!shiftRequest) {
        await scalar("select public.sm_decide_request($1,'approved','',$2) as result", [request, after.revision])
        await db.exec('reset role')
        await db.query("update public.sm_workspaces set data = jsonb_set(data, array['dailyStatuses',$2,'a','requestId'], '\"different-request\"') where id = $1", [workspace, week])
        await login(manager)
        const changed = await state()
        await assert.rejects(() => scalar('select public.sm_revoke_request_approval($1,$2) as result',
          [request, changed.revision]), /REQUEST_STATUS_CHANGED/)
        assert.deepEqual(await state(), changed)
      }
    }
    await db.exec('reset role; set role anon')
    await assert.rejects(() => scalar('select public.sm_cancel_request($1) as result', [manager]), /permission denied/)
    await assert.rejects(() => scalar('select public.sm_revoke_request_approval($1,0) as result', [manager]), /permission denied/)
  } finally { await db.close() }
})
