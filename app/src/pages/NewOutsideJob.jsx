import { useEffect, useState } from "react";
import {
  Alert,
  Autocomplete,
  Button,
  Checkbox,
  Group,
  Select,
  Stack,
  Text,
  TextInput,
  Textarea,
} from "@mantine/core";
import { DateInput } from "@mantine/dates";
import { notifications } from "@mantine/notifications";
import { supabase } from "../lib/supabase";
import { confirmPlaqueUncheck } from "../lib/plaqueGate";
import { generateNumber } from "../lib/generateNumber";
import MWPageHeader from "../components/ui/MWPageHeader";
import MWSection from "../components/ui/MWSection";

function dateValue(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  return value;
}

function customerLabel(customer) {
  return customer.company_name || customer.contact_name ||
    `${customer.first_name || ""} ${customer.last_name || ""}`.trim() ||
    `Customer ${customer.id}`;
}

function customerSuggestions(customers) {
  return Array.from(
    new Map(
      customers
        .map((customer) => customerLabel(customer).trim())
        .filter(Boolean)
        .map((name) => [name.toLocaleLowerCase(), name])
    ).values()
  );
}

export default function NewOutsideJob({ setPage, setSelectedProject }) {
  const [customers, setCustomers] = useState([]);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    project_name: "",
    customer_id: null,
    customer_name: "",
    project_type: "Other Project",
    status: "Needs Scheduling",
    priority: "Normal",
    plaque_required: false,
    assigned_to: "",
    job_address: "",
    city: "",
    state: "NC",
    zip_code: "",
    planned_start_date: null,
    planned_end_date: null,
    due_date: null,
    notes: "",
  });

  useEffect(() => {
    let active = true;
    supabase.from("customers").select("*").order("company_name")
      .then(({ data, error }) => {
        if (!active) return;
        if (error) throw error;
        setCustomers(data || []);
      })
      .catch((error) => notifications.show({
        title: "Customers Could Not Load",
        message: error.message,
        color: "red",
      }));
    return () => { active = false; };
  }, []);

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function saveJob(event) {
    event.preventDefault();
    if (form.planned_start_date && form.planned_end_date && dateValue(form.planned_end_date) < dateValue(form.planned_start_date)) {
      notifications.show({ title: "Invalid Schedule Range", message: "The through date must be on or after the scheduled date.", color: "orange" });
      return;
    }
    if (!form.project_name.trim()) {
      notifications.show({ title: "Job Name Required", message: "Enter a name for this job.", color: "orange" });
      return;
    }

    setSaving(true);
    try {
      const customer = customers.find((item) => String(item.id) === String(form.customer_id));
      const customerName = (form.customer_name || "").trim();
      const projectNumber = await generateNumber("Project");
      const { data, error } = await supabase.from("projects").insert({
        project_number: projectNumber,
        project_name: form.project_name.trim(),
        project_type: form.project_type,
        project_category: "Outside Job",
        outside_job_stage: form.status,
        outside_job_status: "Ready",
        plaque_required: Boolean(form.plaque_required),
        customer_id: form.customer_id ? Number(form.customer_id) : null,
        contact_name: customer
          ? ([customer.first_name, customer.last_name].filter(Boolean).join(" ") || customer.contact_name || customer.company_name || null)
          : customerName || null,
        contact_phone: customer?.phone || null,
        job_address: form.job_address.trim() || customer?.address || null,
        city: form.city.trim() || customer?.city || null,
        state: form.state.trim() || customer?.state || null,
        zip_code: form.zip_code.trim() || customer?.zip || null,
        assigned_to: form.assigned_to.trim() || null,
        status: form.status === "Site Visit / Estimate" ? "Needs Scheduling" : form.status,
        priority: form.priority,
        work_location: "Outside Job",
        planned_start_date: dateValue(form.planned_start_date),
        planned_end_date: dateValue(form.planned_end_date),
        due_date: dateValue(form.due_date),
        notes: form.notes.trim() || null,
        site_visit_required: false,
        measurements_required: false,
        quote_required: false,
        fabrication_required: false,
        test_fit_required: false,
        finish_required: false,
        install_required: false,
        design_required: false,
        assembly_required: false,
        quote_status: "Not Required",
        approval_status: "Bypassed",
        customer_approval_required: false,
        down_payment_required: false,
        down_payment_status: "Not Required",
        balance_status: "Not Required",
        is_active: true,
      }).select("*").single();
      if (error) throw error;

      setSelectedProject?.(data);
      notifications.show({ title: "Job Created", message: `${data.project_number} is ready to track. Attach a quote whenever you need one.`, color: "green" });
      setPage("projectDetails");
    } catch (error) {
      notifications.show({ title: "Job Could Not Be Created", message: error.message, color: "red" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <MWPageHeader
        title="Add Fabrication Job"
        subtitle="Create the job directly. Add a quote later if one applies."
        setPage={setPage}
        showBack
        backPage="projects"
        backLabel="Job Tracker"
        showDashboard
      />
      <MWSection title="Job Details">
        <form onSubmit={saveJob}>
          <Stack gap="md">
            <Alert color="blue" title="A quote is optional">This job is saved directly to the tracker. It will not wait for a quote, approval, or deposit.</Alert>
            <TextInput
              label="Job Name"
              placeholder="Example: Smith porch railing repair"
              required
              value={form.project_name}
              onChange={(event) => {
                const projectName = event.currentTarget.value;
                setForm((current) => ({ ...current, project_name: projectName }));
              }}
            />
            <Autocomplete
              label="Customer"
              placeholder="Choose an existing customer or type a name"
              data={customerSuggestions(customers)}
              value={form.customer_name}
              onChange={(value) => {
                const matchedCustomer = customers.find(
                  (customer) => customerLabel(customer).toLowerCase() === value.trim().toLowerCase()
                );
                setForm((current) => ({
                  ...current,
                  customer_name: value,
                  customer_id: matchedCustomer ? String(matchedCustomer.id) : null,
                }));
              }}
            />
            <Group grow align="flex-start">
              <Select label="Job Type" data={["Other Project", "Railings & Handrails", "Gates & Fences", "Repair & Restoration", "Custom Fabrication", "Install & Field Work"]} value={form.project_type} onChange={(value) => update("project_type", value || "Other Project")} allowDeselect={false} />
              <Select label="Status" data={["Needs Scheduling", "Site Visit / Estimate", "Scheduled", "Fabrication", "Test Fit", "Finish / Powder", "Assembly", "Install", "On Hold"]} value={form.status} onChange={(value) => update("status", value || "Needs Scheduling")} allowDeselect={false} />
              <Select label="Priority" data={["Low", "Normal", "High", "Rush"]} value={form.priority} onChange={(value) => update("priority", value || "Normal")} allowDeselect={false} />
            </Group>
            <Checkbox
              label="This job needs a plaque"
              checked={Boolean(form.plaque_required)}
              onChange={(event) => {
                const nextValue = event.currentTarget.checked;
                if (!confirmPlaqueUncheck(form.plaque_required, nextValue)) return;
                update("plaque_required", nextValue);
              }}
            />
            <Group grow>
              <DateInput label="Scheduled Date" description="First day on the company calendar." clearable value={form.planned_start_date} onChange={(value) => update("planned_start_date", value)} />
              <DateInput label="Through Date" description="Last day on the calendar. Leave blank for one day." clearable minDate={form.planned_start_date || undefined} value={form.planned_end_date} onChange={(value) => update("planned_end_date", value)} />
            </Group>
            <Group grow>
              <DateInput label="Due Date" clearable value={form.due_date} onChange={(value) => update("due_date", value)} />
              <TextInput label="Assigned To" placeholder="Optional" value={form.assigned_to} onChange={(event) => update("assigned_to", event.currentTarget.value)} />
            </Group>
            <Group grow>
              <TextInput label="Job Address" placeholder="Optional" value={form.job_address} onChange={(event) => update("job_address", event.currentTarget.value)} />
            </Group>
            <Group grow>
              <TextInput label="City" value={form.city} onChange={(event) => update("city", event.currentTarget.value)} />
              <TextInput label="State" value={form.state} onChange={(event) => update("state", event.currentTarget.value)} />
              <TextInput label="ZIP" value={form.zip_code} onChange={(event) => update("zip_code", event.currentTarget.value)} />
            </Group>
            <Textarea label="Notes" minRows={3} placeholder="Scope, access notes, or anything the crew should know." value={form.notes} onChange={(event) => update("notes", event.currentTarget.value)} />
            <Group justify="flex-end">
              <Button type="button" variant="default" onClick={() => setPage("projects")}>Cancel</Button>
              <Button type="submit" color="red" loading={saving}>Create Job</Button>
            </Group>
            <Text size="xs" c="dimmed">The job number is assigned automatically. You can attach an existing quote from the job overview after saving.</Text>
          </Stack>
        </form>
      </MWSection>
    </>
  );
}
