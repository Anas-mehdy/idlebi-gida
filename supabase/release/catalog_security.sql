-- Run as one transaction at the approved cutover, after verifying the sole
-- confirmed Supabase Auth account is the operator. Customers use device sessions.
begin;
create table public.catalog_admins (user_id uuid primary key references auth.users(id));
alter table public.catalog_admins enable row level security;
revoke all on public.catalog_admins from public, anon, authenticated, service_role;
grant select on public.catalog_admins to service_role;
do $$
begin
  if (select count(*) from auth.users) <> 1 then
    raise exception 'Review the administrator list before deployment';
  end if;
  insert into public.catalog_admins
    select id from auth.users where email_confirmed_at is not null
      and last_sign_in_at is not null and not is_anonymous and deleted_at is null
      and (banned_until is null or banned_until < now());
  if not found then raise exception 'No eligible operator'; end if;
end $$;

create function public.is_catalog_admin() returns boolean language sql stable
security definer set search_path = '' as $$
  select exists (select 1 from public.catalog_admins where user_id = auth.uid())
$$;
revoke all on function public.is_catalog_admin() from public, anon;
grant execute on function public.is_catalog_admin() to authenticated;

-- Intersect all existing permissive policies with operator membership.
do $$
declare t text;
begin
  foreach t in array array['products','categories','orders','order_items','customers',
    'order_payments','customer_access_links','customer_devices','customer_sessions',
    'security_events','settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy catalog_operator_only on public.%I as restrictive
      for all to authenticated using ((select public.is_catalog_admin()))
      with check ((select public.is_catalog_admin()))',t);
  end loop;
end $$;
alter function public.adjust_inventory_stock(uuid,integer) security invoker;
revoke execute on function public.adjust_inventory_stock(uuid,integer) from public, anon;
grant execute on function public.adjust_inventory_stock(uuid,integer) to authenticated;
create policy catalog_image_insert on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'product-images' or (select public.is_catalog_admin()));
create policy catalog_image_update on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'product-images' or (select public.is_catalog_admin()))
  with check (bucket_id <> 'product-images' or (select public.is_catalog_admin()));
create policy catalog_image_delete on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'product-images' or (select public.is_catalog_admin()));
-- A waiting registration can be exchanged exactly once, while its link is valid.
create function public.redeem_registration(p_device uuid, p_link uuid, p_pending text, p_session text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare owner_id uuid;
begin
  update public.customer_devices d set device_token_hash = gen_random_uuid()::text,
    last_seen_at = now()
    from public.customer_access_links l, public.customers c
    where d.id=p_device and d.device_token_hash=p_pending and d.status='approved'
      and d.customer_id=c.id and c.status='active' and l.customer_id=c.id
      and l.id=p_link and l.status='active' and l.revoked_at is null
      and (l.expires_at is null or l.expires_at > now())
    returning d.customer_id into owner_id;
  if not found then return false; end if;
  insert into public.customer_sessions(customer_id,device_id,session_token_hash,expires_at)
    values(owner_id,p_device,p_session,now()+interval '180 days');
  return true;
end $$;
revoke all on function public.redeem_registration(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.redeem_registration(uuid,uuid,text,text) to service_role;
create function public.rotate_customer_link(p_customer uuid, p_link uuid, p_hash text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.customers where id=p_customer for update;
  if not found then raise exception 'Unknown customer'; end if;
  update public.customer_access_links set status='revoked',revoked_at=now()
    where customer_id=p_customer and status='active';
  insert into public.customer_access_links(id,customer_id,token_hash,status)
    values(p_link,p_customer,p_hash,'active');
end $$;
revoke all on function public.rotate_customer_link(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.rotate_customer_link(uuid,uuid,text) to service_role;
commit;
