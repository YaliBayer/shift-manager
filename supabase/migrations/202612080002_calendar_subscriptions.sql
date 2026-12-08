begin;

create table shift_private.calendar_subscriptions (
  workspace_id uuid not null,
  user_id uuid not null,
  worker_id text not null,
  token_hash text not null unique,
  primary key (workspace_id, user_id),
  foreign key (workspace_id, user_id) references public.sm_members(workspace_id, user_id) on delete cascade
);
revoke all on shift_private.calendar_subscriptions from public, anon, authenticated;

create function public.sm_create_calendar_link(p_workspace uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare worker text; token text;
begin
  perform 1 from public.sm_workspaces where id = p_workspace for update;
  select worker_id into worker from public.sm_members where workspace_id = p_workspace and user_id = auth.uid();
  if worker is null then raise exception 'WORKER_LINK_REQUIRED'; end if;
  if not exists (
    select 1 from public.sm_workspaces w, jsonb_array_elements(w.data->'workers') item
    where w.id = p_workspace and item->>'id' = worker
  ) then raise exception 'UNKNOWN_WORKER'; end if;
  token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into shift_private.calendar_subscriptions(workspace_id, user_id, worker_id, token_hash)
    values (p_workspace, auth.uid(), worker, encode(sha256(convert_to(token, 'UTF8')), 'hex'))
    on conflict (workspace_id, user_id) do update
      set worker_id = excluded.worker_id, token_hash = excluded.token_hash;
  return token;
end $$;

create function public.sm_revoke_calendar_link(p_workspace uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if public.sm_role(p_workspace) is null then raise exception 'MEMBERSHIP_REQUIRED'; end if;
  delete from shift_private.calendar_subscriptions where workspace_id = p_workspace and user_id = auth.uid();
end $$;

-- A reassigned account must never inherit an old calendar link, even if linked back later.
create function shift_private.revoke_relinked_calendar() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.worker_id is distinct from new.worker_id then
    delete from shift_private.calendar_subscriptions
      where workspace_id = old.workspace_id and user_id = old.user_id;
  end if;
  return new;
end $$;
create trigger sm_calendar_worker_changed after update of worker_id on public.sm_members
  for each row execute function shift_private.revoke_relinked_calendar();

-- Statuses, like shifts, are exported only from an explicitly published snapshot.
create or replace function public.sm_publish_week(p_workspace uuid, p_week date, p_revision bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare workspace public.sm_workspaces; snapshot jsonb; published_list jsonb; statuses jsonb;
begin
  select * into workspace from public.sm_workspaces where id = p_workspace for update;
  if not found then raise exception 'WORKSPACE_NOT_FOUND'; end if;
  if public.sm_role(p_workspace) is distinct from 'manager' then raise exception 'MANAGER_REQUIRED'; end if;
  if workspace.revision is distinct from p_revision then raise exception 'STALE_REVISION'; end if;
  if p_week is null or extract(dow from p_week) <> 0 then raise exception 'INVALID_WEEK'; end if;
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into statuses
    from jsonb_each(workspace.data->'dailyStatuses') where key >= p_week::text and key <= (p_week + 6)::text;
  snapshot := jsonb_build_object(
    'shifts', workspace.data->'shifts', 'customStatuses', workspace.data->'customStatuses',
    'assignments', coalesce(workspace.data->'assignments'->p_week::text, '{}'::jsonb),
    'lockedSlots', coalesce(workspace.data->'lockedSlots'->p_week::text, '[]'::jsonb),
    'dailyStatuses', statuses, 'publishedAt', to_jsonb(now())
  );
  update public.sm_workspaces set published_weeks = jsonb_set(published_weeks, array[p_week::text], snapshot),
    revision = revision + 1 where id = p_workspace returning * into workspace;
  select coalesce(jsonb_agg(key order by key), '[]'::jsonb) into published_list
    from jsonb_object_keys(workspace.published_weeks) as weeks(key);
  return (to_jsonb(workspace) - 'published_weeks') || jsonb_build_object('publishedWeeks', published_list);
end $$;

-- Bearer-token access exposes only event titles/times for the bound worker, never raw schedules.
create function public.sm_calendar_feed(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare subscription shift_private.calendar_subscriptions; workspace public.sm_workspaces;
  week record; slot record; day record; template jsonb; cell jsonb; occurrence record;
  events jsonb := '[]'::jsonb; identity text; stamp text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select c.* into subscription from shift_private.calendar_subscriptions c
    join public.sm_members m on m.workspace_id = c.workspace_id and m.user_id = c.user_id and m.worker_id = c.worker_id
    where c.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  if not found then return null; end if;
  select * into workspace from public.sm_workspaces where id = subscription.workspace_id;
  if not exists (select 1 from jsonb_array_elements(workspace.data->'workers') w where w->>'id' = subscription.worker_id)
    then return null; end if;
  for week in select * from jsonb_each(workspace.published_weeks) order by key loop
    stamp := to_char((week.value->>'publishedAt')::timestamptz at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"');
    for slot in select * from jsonb_each(week.value->'assignments') order by key loop
      if not (slot.value ? subscription.worker_id) then continue; end if;
      select value into template from jsonb_array_elements(week.value->'shifts') where value->>'id' = substring(slot.key from 3);
      if template is null then raise exception 'UNKNOWN_SHIFT'; end if;
      select * into occurrence from shift_private.occurrence_window(week.key::date, left(slot.key, 1)::integer, template);
      identity := md5(workspace.id::text || ':' || subscription.worker_id || ':' || week.key || ':' || slot.key);
      events := events || jsonb_build_array(jsonb_build_object(
        'uid', identity || '@shift-manager', 'summary', template->>'name', 'stamp', stamp, 'allDay', false,
        'start', to_char(occurrence.starts at time zone 'Asia/Jerusalem' at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"'),
        'end', to_char(occurrence.ends at time zone 'Asia/Jerusalem' at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"')
      ));
    end loop;
    for day in select * from jsonb_each(coalesce(week.value->'dailyStatuses', '{}'::jsonb)) order by key loop
      cell := day.value->subscription.worker_id;
      if cell is null then continue; end if;
      -- Request-based personal statuses belong to their requester, not a later linked account.
      if cell ? 'requestId' and not exists (
        select 1 from public.sm_requests r where r.id::text = cell->>'requestId'
          and r.workspace_id = workspace.id and r.user_id = subscription.user_id
      ) then continue; end if;
      identity := md5(workspace.id::text || ':' || subscription.worker_id || ':status:' || day.key);
      events := events || jsonb_build_array(jsonb_build_object(
        'uid', identity || '@shift-manager', 'summary', cell->>'label', 'stamp', stamp, 'allDay', true,
        'start', to_char(day.key::date, 'YYYYMMDD'), 'end', to_char(day.key::date + 1, 'YYYYMMDD')
      ));
    end loop;
  end loop;
  return jsonb_build_object('name', workspace.name, 'events', events);
end $$;

revoke all on function public.sm_create_calendar_link(uuid), public.sm_revoke_calendar_link(uuid),
  public.sm_calendar_feed(text), shift_private.revoke_relinked_calendar() from public, anon, authenticated;
grant execute on function public.sm_create_calendar_link(uuid), public.sm_revoke_calendar_link(uuid) to authenticated;
grant execute on function public.sm_calendar_feed(text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
