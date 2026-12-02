alter table public.customer_orders
  add column if not exists design_updated_at timestamptz,
  add column if not exists design_updated_by text;

comment on column public.customer_orders.design_updated_at is
  'Timestamp of the latest saved design instructions for this customer order.';

comment on column public.customer_orders.design_updated_by is
  'Employee name associated with the latest saved design instructions.';
