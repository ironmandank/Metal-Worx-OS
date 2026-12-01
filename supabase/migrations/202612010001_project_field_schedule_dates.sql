alter table public.projects
  add column if not exists assembly_start timestamptz,
  add column if not exists field_schedule_events jsonb not null default '[]'::jsonb;

comment on column public.projects.assembly_start is
  'Planned assembly date shown on the shared Field Schedule calendar.';

comment on column public.projects.field_schedule_events is
  'Additional named project schedule dates shown on the shared Field Schedule calendar.';
