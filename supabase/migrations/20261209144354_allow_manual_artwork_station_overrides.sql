CREATE OR REPLACE FUNCTION public.mw_move_artwork_to_station(
  p_work_order_id bigint,
  p_target_department text,
  p_actor text DEFAULT NULL::text,
  p_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_source public.work_orders%rowtype;
  v_target public.work_orders%rowtype;
  v_total integer;
  v_completed integer;
  v_progress integer;
  v_order_status text;
  v_is_admin boolean;
  v_target_rank integer;
  v_insert_order integer;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public.employee_profiles
    WHERE auth_user_id = (SELECT auth.uid())
      AND is_active IS TRUE
      AND lower(coalesce(access_level, '')) LIKE '%admin%'
  ) INTO v_is_admin;
  IF NOT v_is_admin THEN
    RAISE EXCEPTION 'Administrator access is required to move artwork between stages.';
  END IF;

  IF p_target_department IS NULL OR p_target_department NOT IN (
    'Design', 'Laser', 'Welding', 'Prep', 'Paint/Powder', 'Assembly', 'Final QC / Showroom'
  ) THEN
    RAISE EXCEPTION 'Choose a valid artwork stage.';
  END IF;

  SELECT * INTO v_source
  FROM public.work_orders
  WHERE id = p_work_order_id AND is_active IS TRUE
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This artwork job is no longer active. Refresh the workflow.';
  END IF;

  SELECT * INTO v_target
  FROM public.work_orders
  WHERE production_job_id = v_source.production_job_id
    AND is_active IS TRUE
    AND department = p_target_department
  ORDER BY step_order, id
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    v_target_rank := array_position(
      ARRAY['Design', 'Laser', 'Welding', 'Prep', 'Paint/Powder', 'Assembly', 'Final QC / Showroom']::text[],
      p_target_department
    );

    SELECT min(step_order) INTO v_insert_order
    FROM public.work_orders
    WHERE production_job_id = v_source.production_job_id
      AND is_active IS TRUE
      AND coalesce(
        array_position(
          ARRAY['Design', 'Laser', 'Welding', 'Prep', 'Paint/Powder', 'Assembly', 'Final QC / Showroom']::text[],
          department
        ),
        999
      ) > v_target_rank;

    IF v_insert_order IS NULL THEN
      SELECT coalesce(max(step_order), 0) + 1 INTO v_insert_order
      FROM public.work_orders
      WHERE production_job_id = v_source.production_job_id
        AND is_active IS TRUE;
    END IF;

    UPDATE public.work_orders
    SET step_order = step_order + 1
    WHERE production_job_id = v_source.production_job_id
      AND is_active IS TRUE
      AND step_order >= v_insert_order;

    INSERT INTO public.work_orders (
      production_job_id, customer_order_id, customer_id, product_template_id,
      step_name, department, step_order, estimated_hours, status, notes,
      is_active, customer_order_item_id, quantity, project_id, assigned_to,
      priority, blocked_reason, started_at, completed_at, station_entered_at, updated_at
    )
    VALUES (
      v_source.production_job_id, v_source.customer_order_id, v_source.customer_id,
      v_source.product_template_id, p_target_department, p_target_department,
      v_insert_order, NULL, 'Pending', NULL, TRUE, v_source.customer_order_item_id,
      v_source.quantity, v_source.project_id, NULL, coalesce(v_source.priority, 'Normal'),
      NULL, NULL, NULL, now(), now()
    )
    RETURNING * INTO v_target;
  END IF;

  IF v_source.id = v_target.id AND v_source.status IN ('Ready', 'In Progress', 'Blocked') THEN
    RETURN jsonb_build_object(
      'work_order_id', v_target.id,
      'production_job_id', v_target.production_job_id,
      'department', v_target.department,
      'status', v_target.status
    );
  END IF;

  IF coalesce(v_target.step_order, 0) > coalesce(v_source.step_order, 0) THEN
    UPDATE public.work_orders
    SET status = 'Completed',
        completed_at = coalesce(completed_at, now()),
        blocked_reason = NULL,
        notes = concat_ws(
          chr(10),
          nullif(notes, ''),
          'Stage advanced by ' || coalesce(nullif(trim(p_actor), ''), 'Production Team') ||
          CASE WHEN nullif(trim(coalesce(p_reason, '')), '') IS NOT NULL
            THEN ': ' || trim(p_reason) ELSE '' END
        )
    WHERE production_job_id = v_source.production_job_id
      AND is_active IS TRUE
      AND coalesce(step_order, 0) < coalesce(v_target.step_order, 0)
      AND status <> 'Completed';
  END IF;

  UPDATE public.work_orders
  SET status = 'Pending',
      started_at = NULL,
      completed_at = NULL,
      blocked_reason = NULL
  WHERE production_job_id = v_source.production_job_id
    AND is_active IS TRUE
    AND coalesce(step_order, 0) >= coalesce(v_target.step_order, 0)
    AND id <> v_target.id;

  UPDATE public.work_orders
  SET status = 'Ready',
      started_at = NULL,
      completed_at = NULL,
      blocked_reason = NULL,
      station_entered_at = now(),
      updated_at = now()
  WHERE id = v_target.id;

  SELECT count(*), count(*) FILTER (WHERE status = 'Completed')
  INTO v_total, v_completed
  FROM public.work_orders
  WHERE production_job_id = v_source.production_job_id AND is_active IS TRUE;

  v_progress := CASE WHEN v_total > 0
    THEN floor((v_completed::numeric / v_total) * 100)::integer
    ELSE 0
  END;

  UPDATE public.production_jobs
  SET current_department = v_target.department,
      status = 'In Progress',
      progress_percent = v_progress,
      completed_at = NULL
  WHERE id = v_source.production_job_id;

  v_order_status := CASE v_target.department
    WHEN 'Design' THEN 'In Design'
    WHEN 'Laser' THEN 'In Laser'
    WHEN 'Welding' THEN 'In Welding'
    WHEN 'Prep' THEN 'In Prep'
    WHEN 'Paint/Powder' THEN 'In Paint/Powder'
    WHEN 'Assembly' THEN 'In Assembly'
    ELSE 'Final QC / Showroom'
  END;

  IF v_source.customer_order_id IS NOT NULL THEN
    UPDATE public.customer_orders
    SET status = v_order_status,
        design_status = CASE WHEN v_target.department = 'Design' THEN 'In Design' ELSE design_status END,
        fulfillment_completed = FALSE,
        fulfilled_at = NULL,
        closed_at = NULL,
        updated_at = now()
    WHERE id = v_source.customer_order_id;
  END IF;

  INSERT INTO public.work_order_activity (
    work_order_id, production_job_id, event_type, from_status, to_status,
    from_department, to_department, actor, notes
  ) VALUES (
    v_source.id, v_source.production_job_id, 'Artwork Stage Changed', v_source.status, 'Ready',
    v_source.department, v_target.department, nullif(trim(coalesce(p_actor, '')), ''),
    coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Moved from the unified Artwork Workflow.')
  );

  RETURN jsonb_build_object(
    'work_order_id', v_target.id,
    'production_job_id', v_target.production_job_id,
    'department', v_target.department,
    'status', 'Ready',
    'progress_percent', v_progress
  );
END;
$function$;