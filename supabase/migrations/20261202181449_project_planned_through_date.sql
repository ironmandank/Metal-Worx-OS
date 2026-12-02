alter table public.projects
  add column if not exists planned_end_date date;

comment on column public.projects.planned_end_date is
  'Inclusive last day a planned project occupies the company and field schedule calendars.';

alter table public.projects
  add constraint projects_planned_end_date_check
  check (planned_end_date is null or planned_start_date is null or planned_end_date >= planned_start_date);
