-- 202612030001_respond_rate_limit_idempotency.sql
-- Respond-only rate limits and atomic/idempotent proposal decisions.
-- No tables, columns, indexes, triggers, secrets, or policies are changed.
-- SECURITY INVOKER is intentional: Edge calls these RPCs with service_role,
-- which already owns the required table privileges and bypasses RLS.
-- The RPCs are not executable by anon/authenticated/PUBLIC.

begin;

create or replace function public.record_respond_attempt(
  p_bucket text,
  p_ip_hash text,
  p_request_id text,
  p_max_failures integer
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_ip_hash text;
  v_email_hash text;
  v_request_id text;
  v_failed_count integer := 0;
  v_oldest timestamptz;
  v_attempt_id uuid;
  v_lock_key bigint;
  v_now timestamptz;
  v_retry_after integer;
begin
  if p_bucket is null
     or p_bucket not in ('pair', 'ip', 'id')
     or p_ip_hash is null
     or p_ip_hash !~ '^[0-9a-f]{64}$'
     or p_request_id is null
     or length(p_request_id) < 1
     or length(p_request_id) > 80
     or p_max_failures is null then
    raise exception 'Invalid Respond rate-limit key' using errcode = '22023';
  end if;

  -- The Edge Function supplies fixed limits. Reject any other values.
  if (p_bucket = 'pair' and p_max_failures <> 5)
     or (p_bucket = 'id' and p_max_failures <> 25)
     or (p_bucket = 'ip' and p_max_failures <> 30) then
    raise exception 'Invalid Respond rate-limit threshold' using errcode = '22023';
  end if;

  case p_bucket
    when 'pair' then
      v_ip_hash := p_ip_hash;
      v_email_hash := pg_catalog.repeat('1', 64);
      v_request_id := p_request_id;
    when 'ip' then
      v_ip_hash := p_ip_hash;
      v_email_hash := pg_catalog.repeat('2', 64);
      v_request_id := 'RESPOND-IP';
    when 'id' then
      -- Deliberately ignore the supplied IP hash. This bucket spans all IPs.
      v_ip_hash := pg_catalog.repeat('4', 64);
      v_email_hash := pg_catalog.repeat('3', 64);
      v_request_id := p_request_id;
  end case;

  v_lock_key := pg_catalog.hashtextextended(
    v_ip_hash || ':' || v_email_hash || ':' || v_request_id,
    0
  );
  perform pg_catalog.pg_advisory_xact_lock(v_lock_key);

  v_now := pg_catalog.clock_timestamp();

  select count(*)::integer, min(created_at)
    into v_failed_count, v_oldest
    from public.track_attempts
   where ip_hash = v_ip_hash
     and email_hash = v_email_hash
     and request_id = v_request_id
     and succeeded = false
     and created_at >= v_now - interval '15 minutes';

  if v_failed_count >= p_max_failures then
    v_retry_after := greatest(
      1,
      ceil(extract(epoch from ((v_oldest + interval '15 minutes') - v_now)))::integer
    );

    -- A denied request creates no row in this bucket.
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'attempt_id', null,
      'failed_count', v_failed_count,
      'retry_after_seconds', v_retry_after,
      'bucket', p_bucket
    );
  end if;

  -- Pessimistic insert: remains a failure unless identity is rejected,
  -- or the Edge Function marks it non-failure in its finally block.
  insert into public.track_attempts (ip_hash, email_hash, request_id, succeeded)
  values (v_ip_hash, v_email_hash, v_request_id, false)
  returning id into v_attempt_id;

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'attempt_id', v_attempt_id,
    'failed_count', v_failed_count + 1,
    'retry_after_seconds', 0,
    'bucket', p_bucket
  );
end;
$function$;

create or replace function public.mark_respond_attempts_non_failure(
  p_attempt_ids uuid[]
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_updated integer := 0;
begin
  if p_attempt_ids is null or pg_catalog.cardinality(p_attempt_ids) = 0 then
    return 0;
  end if;

  update public.track_attempts
     set succeeded = true
   where id = any(p_attempt_ids)
     and succeeded = false;

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$function$;

create or replace function public.respond_commission_proposal(
  p_commission_id text,
  p_response text,
  p_note text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_order public.commission_requests%rowtype;
  v_track public.order_tracks%rowtype;
  v_status text;
  v_payment text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_proposal jsonb;
  v_updates jsonb;
begin
  if coalesce(p_commission_id, '') !~ '^COMMISSION-[0-9]{4}-[0-9]{4,}$'
     or p_response is null
     or p_response not in ('Accepted', 'Declined')
     or (p_note is not null and length(p_note) > 1000) then
    raise exception 'Invalid proposal response payload' using errcode = '22023';
  end if;

  select *
    into v_order
    from public.commission_requests
   where id = p_commission_id
   for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  select *
    into v_track
    from public.order_tracks
   where id = p_commission_id
   for update;

  if not found then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  end if;

  if v_track.proposal is null
     or pg_catalog.jsonb_typeof(v_track.proposal) is distinct from 'object' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NO_PROPOSAL');
  end if;

  if pg_catalog.jsonb_typeof(coalesce(v_track.updates, '[]'::jsonb)) is distinct from 'array' then
    raise exception 'Commission tracking updates are invalid' using errcode = '22023';
  end if;

  if v_track.proposal->>'response' in ('Accepted', 'Declined')
     or coalesce(v_track.proposal->>'respondedAt', '') <> '' then
    if v_track.proposal->>'response' = p_response then
      -- Idempotent replay: no UPDATE, no appended history, no status change.
      -- p_note is deliberately ignored; return the persisted row unchanged.
      return pg_catalog.jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'track', pg_catalog.to_jsonb(v_track)
      );
    end if;

    return pg_catalog.jsonb_build_object('ok', false, 'code', 'ALREADY_RESPONDED');
  end if;

  if v_order.status is null
     or v_order.status not in ('Proposal Sent', 'Awaiting Client Approval')
     or v_track.status is null
     or v_track.status not in ('Proposal Sent', 'Awaiting Client Approval') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'NOT_PENDING');
  end if;

  v_payment := coalesce(v_track.payment, 'Unpaid');
  v_status := case
    when p_response = 'Accepted' then 'Awaiting Payment'
    else 'Cancelled'
  end;
  if v_payment = 'Paid' and v_status = 'Awaiting Payment' then
    v_status := 'Paid';
  end if;

  v_proposal := v_track.proposal || pg_catalog.jsonb_build_object(
    'response', p_response,
    'respondedAt', v_now
  );

  v_updates := coalesce(v_track.updates, '[]'::jsonb) ||
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'at', v_now,
        'from', 'client',
        'decision', p_response,
        'text', coalesce(
          nullif(pg_catalog.btrim(p_note), ''),
          'Client: ' || p_response
        )
      )
    );

  -- Self-contained transaction. Does not call sync_commission_state because
  -- its Production and Staging definitions have different SHA-256 hashes.
  update public.commission_requests
     set status = v_status,
         payment = v_payment,
         notes = coalesce(v_order.notes, ''),
         "finalPrice" = v_order."finalPrice",
         "extraLines" = coalesce(v_order."extraLines", '')
   where id = p_commission_id;

  if not found then
    raise exception 'Commission request not found' using errcode = 'P0002';
  end if;

  insert into public.commission_management (
    id, status, payment, notes, "finalPrice", "extraLines"
  ) values (
    p_commission_id, v_status, v_payment, coalesce(v_order.notes, ''),
    v_order."finalPrice", coalesce(v_order."extraLines", '')
  )
  on conflict (id) do update set
    status = excluded.status,
    payment = excluded.payment,
    notes = excluded.notes,
    "finalPrice" = excluded."finalPrice",
    "extraLines" = excluded."extraLines";

  update public.order_tracks
     set status = v_status,
         payment = v_payment,
         proposal = v_proposal,
         updates = v_updates
   where id = p_commission_id
   returning * into v_track;

  if not found then
    raise exception 'Tracking record not found' using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'track', pg_catalog.to_jsonb(v_track)
  );
end;
$function$;

revoke all on function public.record_respond_attempt(text, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.mark_respond_attempts_non_failure(uuid[])
  from public, anon, authenticated;
revoke all on function public.respond_commission_proposal(text, text, text)
  from public, anon, authenticated;

grant execute on function public.record_respond_attempt(text, text, text, integer)
  to service_role;
grant execute on function public.mark_respond_attempts_non_failure(uuid[])
  to service_role;
grant execute on function public.respond_commission_proposal(text, text, text)
  to service_role;

commit;
