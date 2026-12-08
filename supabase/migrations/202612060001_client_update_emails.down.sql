-- Rollback for client update email support. Preserves all notification rows.
drop function if exists public.reserve_client_update_notification(text, uuid, text, text, text, text);

drop index if exists public.notifications_order_status_created_at_idx;
drop index if exists public.notifications_status_created_at_idx;
drop index if exists public.notifications_order_event_id_uidx;

alter table public.commission_requests
  drop column if exists client_updates_muted;

alter table public.notifications
  drop column if exists error_code,
  drop column if exists locale,
  drop column if exists event_type,
  drop column if exists event_id;
