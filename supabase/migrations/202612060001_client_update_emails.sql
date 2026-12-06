-- Client update email support. Additive only; do not run in Preview/Production without approval.
alter table public.notifications
  add column if not exists event_id uuid,
  add column if not exists event_type text,
  add column if not exists locale text,
  add column if not exists error_code text;

alter table public.commission_requests
  add column if not exists client_updates_muted boolean not null default false;

create unique index if not exists notifications_order_event_id_uidx
  on public.notifications (order_id, event_id)
  where event_id is not null;

create index if not exists notifications_status_created_at_idx
  on public.notifications (status, created_at desc);

create index if not exists notifications_order_status_created_at_idx
  on public.notifications (order_id, status, created_at desc);

create or replace function public.reserve_client_update_notification(
  p_order_id text,
  p_event_id uuid,
  p_event_type text,
  p_locale text,
  p_kind text,
  p_recipient text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_existing public.notifications%rowtype;
  v_order_count integer;
  v_global_count integer;
  v_id uuid;
begin
  if p_order_id is null or p_event_id is null
     or p_event_type not in ('proposal','progress','status','finished_art','manual')
     or p_locale not in ('en','id')
     or p_kind is null or p_recipient is null then
    return pg_catalog.jsonb_build_object('code','INVALID_ARGUMENT');
  end if;

  -- A single transaction-scoped advisory lock serializes new update reservations,
  -- making the per-order and global counters race-safe across concurrent requests.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('malkiaa-client-update-email-reservation', 0)
  );

  select * into v_existing
  from public.notifications
  where order_id = p_order_id and event_id = p_event_id
  for update;

  if found then
    if v_existing.status = 'sent' then
      return pg_catalog.jsonb_build_object(
        'code','ALREADY_SENT',
        'notification_id',v_existing.id,
        'locale',v_existing.locale,
        'attempts',v_existing.attempts
      );
    end if;
    if v_existing.status = 'queued'
       and v_existing.created_at >= pg_catalog.now() - interval '5 minutes' then
      return pg_catalog.jsonb_build_object(
        'code','IN_PROGRESS',
        'notification_id',v_existing.id,
        'locale',v_existing.locale,
        'attempts',v_existing.attempts
      );
    end if;
    if v_existing.status not in ('failed','queued') then
      return pg_catalog.jsonb_build_object('code','INVALID_NOTIFICATION_STATE');
    end if;

    -- Retries/reclaims still pass through the global safety guard. Stale queued
    -- rows and failed rows are excluded from the live-reservation count until
    -- they are reclaimed; a reclaimed row is refreshed below and counted again.
    select (
      count(*) filter (
        where status = 'sent'
          and created_at >= pg_catalog.now() - interval '24 hours'
      ) +
      count(*) filter (
        where status = 'queued'
          and event_id is not null
          and created_at >= pg_catalog.now() - interval '5 minutes'
      )
    )::integer into v_global_count
    from public.notifications
    where (status = 'sent' and created_at >= pg_catalog.now() - interval '24 hours')
       or (status = 'queued' and event_id is not null
           and created_at >= pg_catalog.now() - interval '5 minutes');

    if v_global_count >= 80 then
      return pg_catalog.jsonb_build_object('code','QUOTA_RESERVED');
    end if;

    -- Reclaim failed or stale queued rows (>5 minutes). Refresh created_at so
    -- the reclaimed reservation is counted by the global queued-reservation guard.
    -- The current event is excluded from the per-order new-event count below.
    update public.notifications
      set status = 'queued',
          message = 'Queued for delivery',
          error_code = null,
          kind = p_kind,
          created_at = pg_catalog.now()
      where id = v_existing.id;
    return pg_catalog.jsonb_build_object(
      'code','RESERVED',
      'notification_id',v_existing.id,
      'locale',coalesce(v_existing.locale,p_locale),
      'attempts',v_existing.attempts
    );
  end if;

  select count(*)::integer into v_order_count
  from public.notifications
  where order_id = p_order_id
    and event_id is not null
    and event_id <> p_event_id
    and created_at >= pg_catalog.now() - interval '24 hours';

  if v_order_count >= 5 then
    return pg_catalog.jsonb_build_object('code','ORDER_LIMIT');
  end if;

  -- Count already-sent notifications of every kind plus reserved update emails.
  -- This prevents concurrent reservations from bypassing the global safety margin.
  select (
    count(*) filter (
      where status = 'sent'
        and created_at >= pg_catalog.now() - interval '24 hours'
    ) +
    count(*) filter (
      where status = 'queued'
        and event_id is not null
        and created_at >= pg_catalog.now() - interval '5 minutes'
    )
  )::integer into v_global_count
  from public.notifications
  where (status = 'sent' and created_at >= pg_catalog.now() - interval '24 hours')
     or (status = 'queued' and event_id is not null
         and created_at >= pg_catalog.now() - interval '5 minutes');

  if v_global_count >= 80 then
    return pg_catalog.jsonb_build_object('code','QUOTA_RESERVED');
  end if;

  insert into public.notifications (
    order_id, kind, status, message, recipient, attempts, event_id, event_type, locale, error_code
  ) values (
    p_order_id, p_kind, 'queued', 'Queued for delivery', p_recipient, 0,
    p_event_id, p_event_type, p_locale, null
  )
  returning id into v_id;

  return pg_catalog.jsonb_build_object(
    'code','RESERVED',
    'notification_id',v_id,
    'locale',p_locale,
    'attempts',0
  );
end;
$function$;

revoke all on function public.reserve_client_update_notification(text, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.reserve_client_update_notification(text, uuid, text, text, text, text) to service_role;
