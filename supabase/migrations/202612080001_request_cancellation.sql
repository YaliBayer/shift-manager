begin;

alter table public.sm_requests drop constraint sm_requests_status_check;
alter table public.sm_requests add constraint sm_requests_status_check
  check (status in ('pending', 'approved', 'denied', 'cancelled'));

create function public.sm_cancel_request(p_request uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare request public.sm_requests;
begin
  select * into request from public.sm_requests where id = p_request;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  perform 1 from public.sm_workspaces where id = request.workspace_id for update;
  select * into request from public.sm_requests where id = p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if request.user_id is distinct from auth.uid() or public.sm_role(request.workspace_id) is null then
    raise exception 'REQUEST_OWNER_REQUIRED';
  end if;
  if request.status <> 'pending' then raise exception 'REQUEST_NOT_PENDING'; end if;
  update public.sm_requests set status = 'cancelled' where id = p_request;
end $$;

create or replace function public.sm_revoke_request_approval(p_request uuid, p_revision bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare request public.sm_requests; workspace public.sm_workspaces; statuses jsonb; cell jsonb;
  updated jsonb; start_week text; slot_key text; ids jsonb;
begin
  select * into request from public.sm_requests where id = p_request;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  select * into workspace from public.sm_workspaces where id = request.workspace_id for update;
  if public.sm_role(request.workspace_id) is distinct from 'manager' then raise exception 'MANAGER_REQUIRED'; end if;
  if workspace.revision is distinct from p_revision then raise exception 'STALE_REVISION'; end if;
  select * into request from public.sm_requests where id = p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  if request.status <> 'approved' then raise exception 'REQUEST_NOT_APPROVED'; end if;
  updated := workspace.data;
  if request.kind in ('day_shift', 'night_shift') then
    start_week := (request.request_date - extract(dow from request.request_date)::integer)::text;
    slot_key := extract(dow from request.request_date)::integer::text || ':' || request.assigned_shift_id;
    ids := updated->'assignments'->start_week->slot_key;
    if ids is not null then
      updated := jsonb_set(updated, array['assignments', start_week, slot_key], ids - request.worker_id);
    end if;
  else
    statuses := updated->'dailyStatuses';
    cell := statuses->request.request_date::text->request.worker_id;
    if cell is not null then
      if cell->>'requestId' is distinct from request.id::text then raise exception 'REQUEST_STATUS_CHANGED'; end if;
      statuses := statuses #- array[request.request_date::text, request.worker_id];
      if statuses->request.request_date::text = '{}'::jsonb then statuses := statuses - request.request_date::text; end if;
    end if;
    updated := jsonb_set(updated, '{dailyStatuses}', statuses);
  end if;
  update public.sm_workspaces set data = updated, revision = revision + 1 where id = workspace.id;
  update public.sm_requests set status = 'pending', decision_note = '', assigned_shift_id = null,
    decided_by = null, decided_at = null where id = p_request;
end $$;

revoke all on function public.sm_cancel_request(uuid), public.sm_revoke_request_approval(uuid, bigint) from public, anon;
grant execute on function public.sm_cancel_request(uuid), public.sm_revoke_request_approval(uuid, bigint) to authenticated;

notify pgrst, 'reload schema';
commit;
