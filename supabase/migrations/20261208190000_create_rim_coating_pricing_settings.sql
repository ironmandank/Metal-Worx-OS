create table if not exists public.rim_coating_pricing_settings (
  id smallint primary key default 1 check (id = 1),
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table public.rim_coating_pricing_settings enable row level security;

drop policy if exists "Active employees can read rim coating pricing"
  on public.rim_coating_pricing_settings;
create policy "Active employees can read rim coating pricing"
  on public.rim_coating_pricing_settings
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.employee_profiles ep
      where ep.auth_user_id = auth.uid()
        and ep.is_active = true
    )
  );

drop policy if exists "Administrators can insert rim coating pricing"
  on public.rim_coating_pricing_settings;
create policy "Administrators can insert rim coating pricing"
  on public.rim_coating_pricing_settings
  for insert
  to authenticated
  with check (
    exists (
      select 1
      from public.employee_profiles ep
      where ep.auth_user_id = auth.uid()
        and ep.is_active = true
        and ep.access_level = 'Administrator'
    )
  );

drop policy if exists "Administrators can update rim coating pricing"
  on public.rim_coating_pricing_settings;
create policy "Administrators can update rim coating pricing"
  on public.rim_coating_pricing_settings
  for update
  to authenticated
  using (
    exists (
      select 1
      from public.employee_profiles ep
      where ep.auth_user_id = auth.uid()
        and ep.is_active = true
        and ep.access_level = 'Administrator'
    )
  )
  with check (
    exists (
      select 1
      from public.employee_profiles ep
      where ep.auth_user_id = auth.uid()
        and ep.is_active = true
        and ep.access_level = 'Administrator'
    )
  );

grant select on public.rim_coating_pricing_settings to authenticated;
grant insert, update on public.rim_coating_pricing_settings to authenticated;

insert into public.rim_coating_pricing_settings (id, settings)
values (
  1,
  '{
    "laborRate": 150,
    "setupFee": 0,
    "sizeTiers": {
      "15-17": {"laborMinutes": 0, "materialsCharge": 0},
      "18-20": {"laborMinutes": 0, "materialsCharge": 0},
      "21-23": {"laborMinutes": 0, "materialsCharge": 0},
      "24-26": {"laborMinutes": 0, "materialsCharge": 0}
    },
    "adders": {
      "extraBlasting": 0,
      "heavyCorrosion": 0,
      "specialtyColor": 0,
      "clearCoat": 0,
      "multiStage": 0
    }
  }'::jsonb
)
on conflict (id) do nothing;
