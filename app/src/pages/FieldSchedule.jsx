import { useCallback, useEffect, useMemo, useState } from "react";
import { DateInput } from "@mantine/dates";
import { notifications } from "@mantine/notifications";
import {
  Alert,
  Badge,
  Box,
  Button,
  Card,
  Group,
  Loader,
  Modal,
  Paper,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  ThemeIcon,
  Title,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconArrowRight,
  IconCalendarCheck,
  IconChevronLeft,
  IconChevronRight,
  IconClock,
  IconMapPin,
  IconRefresh,
  IconSearch,
  IconTool,
  IconTruckDelivery,
  IconUser,
} from "@tabler/icons-react";

import MWKpiStrip from "../components/ui/MWKpiStrip";
import MWPageHeader from "../components/ui/MWPageHeader";
import OutsideWorkspaceNav from "../components/OutsideWorkspaceNav";
import MWPanel from "../components/ui/MWPanel";
import { supabase } from "../lib/supabase";
import { addDays, buildMonthGrid, dateKey, firstOfMonth, moveMonth } from "../lib/calendar";

const FIELD_CALENDAR_STYLES = `
  .mw-field-calendar { display:grid; grid-template-columns:repeat(7,minmax(130px,1fr)); min-width:910px; border-left:1px solid #2b343a; border-bottom:1px solid #2b343a; }
  .mw-field-weekday { padding:9px; text-align:center; background:#11181d; border-top:1px solid #2b343a; border-right:1px solid #2b343a; color:#9ca8b0; font-size:10px; font-weight:900; text-transform:uppercase; }
  .mw-field-week-row { position:relative; display:grid; grid-column:1 / -1; grid-template-columns:repeat(7,minmax(130px,1fr)); }
  .mw-field-day { min-height:125px; padding:8px; background:#0e1418; border-top:1px solid #2b343a; border-right:1px solid #2b343a; cursor:pointer; }
  .mw-field-week-row .mw-field-day { height:100%; }
  .mw-field-event--range { position:absolute; height:18px; margin:0; padding:3px 6px; z-index:2; border-radius:4px; cursor:pointer; }
  .mw-field-day:hover { background:#172127; } .mw-field-day.outside { opacity:.42; } .mw-field-day.today { box-shadow:inset 0 0 0 2px #e31b2f; }
  .mw-field-day-head { display:flex; justify-content:space-between; gap:5px; margin-bottom:5px; font-weight:900; }
  .mw-field-day-head small { color:#7f8c95; font-size:9px; text-transform:uppercase; }
  .mw-field-event { margin-top:5px; padding:5px 6px; border-left:4px solid #228be6; border-radius:4px; background:#20282e; color:#fff; font-size:9px; font-weight:800; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .mw-field-event.project { border-left-color:#7950f2; } .mw-field-event.tentative { border-left-color:#fab005; border-style:dashed; } .mw-field-event.visit { border-left-color:#228be6; } .mw-field-event.install { border-left-color:#40c057; } .mw-field-event.test { border-left-color:#fd7e14; } .mw-field-event.assembly { border-left-color:#12b886; } .mw-field-event.other { border-left-color:#be4bdb; } .mw-field-event.timeoff { border-left-color:#f06595; background:#30202b; } .mw-field-event.appointment { border-left-color:#22b8cf; background:#173039; }
`;

const SCHEDULE_TYPES = {
  "Site Visit": {
    startField: "site_visit_start",
    endField: "site_visit_end",
    statusField: "site_visit_status",
    icon: IconMapPin,
    color: "blue",
  },
  "Test Fit": {
    startField: "test_fit_start",
    endField: "test_fit_end",
    statusField: "test_fit_status",
    icon: IconTool,
    color: "orange",
  },
  Installation: {
    startField: "install_start",
    endField: "install_end",
    statusField: "install_status",
    icon: IconTruckDelivery,
    color: "violet",
  },
  Assembly: {
    startField: "assembly_start",
    statusField: "assembly_status",
    icon: IconTool,
    color: "teal",
  },
  Other: { icon: IconAlertTriangle, color: "grape" },
};

function getStatusColor(status) {
  if (status === "Completed") return "green";
  if (status === "Scheduled") return "blue";
  if (status === "In Progress") return "orange";
  if (status === "Adjustments Needed") return "red";
  if (status === "Ready to Schedule") return "yellow";
  return "gray";
}

function isFinanciallyCleared(project) {
  return ["Approved", "Bypassed"].includes(project.approval_status) &&
    (!project.down_payment_required || ["Received", "Paid", "Not Required"].includes(project.down_payment_status));
}

function getPlannedCalendarDays(project) {
  if (!project?.planned_start_date) return [];

  const start = String(project.planned_start_date).slice(0, 10);
  const through = String(project.planned_end_date || "").slice(0, 10);
  if (through && through >= start) {
    const days = [];
    for (let index = 0; index < 730; index += 1) {
      const day = addDays(start, index);
      days.push(day);
      if (dateKey(day) >= through) break;
    }
    return days;
  }

  const duration = Math.max(Number(project.planned_duration_days || 1), 1);
  return Array.from({ length: Math.min(duration, 730) }, (_, index) =>
    addDays(start, index)
  );
}

function getCustomerName(customer) {
  if (!customer) return "";

  const firstName = String(customer.first_name || "").trim();
  const lastName = String(customer.last_name || "").trim();
  const normalizedLastName = lastName.toLowerCase();
  const normalizedFirstName = firstName.toLowerCase();
  const fullName = firstName && normalizedLastName.startsWith(`${normalizedFirstName} `)
    ? lastName
    : [firstName, lastName].filter(Boolean).join(" ").trim();

  return (
    fullName ||
    customer.contact_name ||
    customer.name ||
    customer.company_name ||
    ""
  );
}

function getProjectPerson(project, customer) {
  return (
    project.contact_name ||
    project.customer_contact_name ||
    project.customer_name ||
    getCustomerName(customer) ||
    "Customer not assigned"
  );
}

function getProjectCompany(project, customer, person) {
  const company = project.company_name || customer?.company_name || "";
  return company === person ? "" : company;
}

function getProjectItem(project) {
  return (
    project.project_name ||
    project.item_name ||
    project.project_type ||
    project.project_category ||
    project.project_number ||
    "Untitled Project"
  );
}

function getProjectIdentity(project, customer) {
  return `${getProjectPerson(project, customer)} — ${getProjectItem(project)}`;
}

function getLocation(project) {
  const parts = [project.job_address, project.city, project.state].filter(
    Boolean
  );

  return parts.length > 0 ? parts.join(", ") : "Location not set";
}

function getOwner(project) {
  return project.assigned_to || project.intake_owner || "Not assigned";
}

function getWorkDescription(project) {
  return (
    project.scope_of_work ||
    project.project_description ||
    project.work_description ||
    project.description ||
    project.project_type ||
    project.project_category ||
    project.notes ||
    project.project_name ||
    ""
  ).trim();
}

function parseDate(value) {
  if (!value) return null;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateTime(value) {
  const date = parseDate(value);
  if (!date) return "Not scheduled";

  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatCalendarTime(value) {
  if (!value || (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value))) {
    return "";
  }
  const date = parseDate(value);
  return date
    ? date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })
    : "";
}

function parseCalendarDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value);
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (dateOnly) {
    const [, year, month, day] = dateOnly;
    return new Date(Number(year), Number(month) - 1, Number(day), 12, 0, 0, 0);
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  if (!value) return "Not set";

  const source =
    typeof value === "string" && !value.includes("T")
      ? `${value}T00:00:00`
      : value;
  const date = parseDate(source);

  if (!date) return String(value);

  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function startOfDay(value = new Date()) {
  const date = new Date(value);
  date.setHours(0, 0, 0, 0);
  return date;
}

function endOfDay(value = new Date()) {
  const date = new Date(value);
  date.setHours(23, 59, 59, 999);
  return date;
}

function getTiming(start) {
  const date = parseDate(start);
  if (!date) {
    return {
      key: "unscheduled",
      label: "Not Scheduled",
      color: "gray",
    };
  }

  const todayStart = startOfDay();
  const todayEnd = endOfDay();

  if (date < todayStart) {
    return {
      key: "overdue",
      label: "Overdue",
      color: "red",
    };
  }

  if (date <= todayEnd) {
    return {
      key: "today",
      label: "Today",
      color: "green",
    };
  }

  const sevenDays = endOfDay();
  sevenDays.setDate(sevenDays.getDate() + 7);

  if (date <= sevenDays) {
    return {
      key: "week",
      label: "Next 7 Days",
      color: "blue",
    };
  }

  return {
    key: "upcoming",
    label: "Upcoming",
    color: "gray",
  };
}

function getPlannedProjectStage(project) {
  const stage = String(project?.outside_job_stage || "").trim();
  if (stage && stage.toLowerCase() !== "scheduled") return stage;

  const jobDetails = [project?.project_name, project?.notes, project?.scheduled_notes]
    .filter(Boolean)
    .join(" ");
  if (/\\bestimate\\b/i.test(jobDetails)) return "Estimate";
  if (project?.site_visit_required) return "Site Visit / Estimate";

  return stage || project?.status || "Planned Project";
}

function buildScheduleEntries(projects, customers) {
  const entries = [];

  projects.forEach((project) => {
    const definitions = [
      {
        type: "Site Visit",
        required: project.site_visit_required,
      },
      {
        type: "Test Fit",
        required: project.test_fit_required,
      },
      {
        type: "Installation",
        required: project.install_required,
      },
      { type: "Assembly", required: project.assembly_required },
    ];

    definitions.forEach(({ type }) => {
      const config = SCHEDULE_TYPES[type];
      const start = project[config.startField];
      const status = project[config.statusField] || "Not Started";

      if (!start || status === "Completed") return;

      entries.push({
        id: `${type}-${project.id}`,
        type,
        project,
        customer: customers[project.customer_id] || null,
        start,
        end: project[config.endField],
        status,
        config,
        timing: getTiming(start),
      });
    });
  });

  (projects || []).forEach((project) => {
    (project.field_schedule_events || []).forEach((event) => {
      if (!event?.title?.trim() || !event.date) return;
      entries.push({
        id: `Other-${project.id}-${event.id}`,
        type: "Other",
        project,
        customer: customers[project.customer_id] || null,
        start: event.date,
        end: null,
        status: "Scheduled",
        config: SCHEDULE_TYPES.Other,
        eventTitle: event.title.trim(),
        eventNotes: event.notes || "",
        timing: getTiming(event.date),
      });
    });
  });

  return entries.sort(
    (a, b) =>
      (parseDate(a.start)?.getTime() || Number.MAX_SAFE_INTEGER) -
      (parseDate(b.start)?.getTime() || Number.MAX_SAFE_INTEGER)
  );
}

function FieldSchedule({ setPage, setSelectedProject, accessLevel }) {
  const [projects, setProjects] = useState([]);
  const [prequoteVisits, setPrequoteVisits] = useState([]);
  const [companyTimeOffEvents, setCompanyTimeOffEvents] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [currentUserId, setCurrentUserId] = useState("");
  const [timeOffModalOpen, setTimeOffModalOpen] = useState(false);
  const [timeOffSaving, setTimeOffSaving] = useState(false);
  const [timeOffDraft, setTimeOffDraft] = useState({
    id: "",
    employeeName: "",
    category: "Vacation",
    startDate: null,
    endDate: null,
    appointmentTime: "09:00",
    notes: "",
    createdBy: "",
  });
  const [customers, setCustomers] = useState({});
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("All");
  const [typeFilter, setTypeFilter] = useState("All");
  const [search, setSearch] = useState("");
  const [calendarMonth, setCalendarMonth] = useState(() => firstOfMonth());
  const [selectedDay, setSelectedDay] = useState(null);

  const loadSchedule = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    setErrorMessage("");

    try {
      const { data: authData } = await supabase.auth.getUser();
      setCurrentUserId(authData?.user?.id || "");
      const monthDays = buildMonthGrid(calendarMonth);
      const rangeStart = new Date(monthDays[0]);
      rangeStart.setHours(0, 0, 0, 0);
      const rangeEnd = new Date(monthDays[monthDays.length - 1]);
      rangeEnd.setHours(23, 59, 59, 999);

      const [projectResult, customerResult, visitResult, timeOffResult, employeeResult] = await Promise.all([
        supabase
          .from("projects")
          .select("*")
          .eq("is_active", true)
          .neq("status", "Cancelled")
          .order("created_at", { ascending: false }),
        supabase.from("customers").select("*"),
        supabase
          .from("prequote_site_visits")
          .select("*")
          .in("status", ["Open", "Scheduled"])
          .order("requested_visit_date", { ascending: true }),
        supabase
          .from("company_calendar_events")
          .select(`
            *,
            employee_profile:employee_profiles!company_calendar_events_employee_profile_id_fkey(
              id,
              display_name,
              department
            )
          `)
          .in("event_type", ["Time Off", "Employee Unavailable"])
          .neq("status", "Cancelled")
          .lte("start_at", rangeEnd.toISOString())
          .gte("end_at", rangeStart.toISOString())
          .order("start_at", { ascending: true }),
        supabase
          .from("employee_profiles")
          .select("id, display_name, department, is_active")
          .eq("is_active", true)
          .order("display_name", { ascending: true }),
      ]);

      if (projectResult.error) throw projectResult.error;
      if (customerResult.error) throw customerResult.error;
      if (visitResult.error) throw visitResult.error;
      if (timeOffResult.error) throw timeOffResult.error;
      if (employeeResult.error) throw employeeResult.error;

      const customerMap = (customerResult.data || []).reduce(
        (result, customer) => {
          result[customer.id] = customer;
          return result;
        },
        {}
      );

      setProjects(projectResult.data || []);
      setCustomers(customerMap);
      setPrequoteVisits(visitResult.data || []);
      setCompanyTimeOffEvents(timeOffResult.data || []);
      setEmployees(employeeResult.data || []);
    } catch (error) {
      console.error("Field Schedule load error:", error);
      setErrorMessage(
        error.message || "The field schedule could not be loaded."
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [calendarMonth]);

  const isAdministrator = String(accessLevel || "").toLowerCase().includes("admin");

  function openTimeOffEditor(event = null, day = null) {
    const startDate = event ? new Date(event.start_at) : new Date(day || new Date());
    const endDate = event ? new Date(event.end_at) : new Date(day || new Date());
    if (!Number.isNaN(startDate.getTime())) startDate.setHours(12, 0, 0, 0);
    if (!Number.isNaN(endDate.getTime())) endDate.setHours(12, 0, 0, 0);
    const storedCategory = event?.title?.split(" — ").slice(1).join(" — ");
    const categories = ["Appointment", "Vacation", "Day Off", "Sick Leave", "Personal", "Other"];
    setTimeOffDraft({
      id: event?.id || "",
      employeeName: event?.employee_profile?.display_name || event?.title?.split(" — ")[0] || "",
      category: categories.includes(storedCategory) ? storedCategory : "Vacation",
      startDate: dateKey(Number.isNaN(startDate.getTime()) ? new Date() : startDate),
      endDate: dateKey(Number.isNaN(endDate.getTime()) ? new Date() : endDate),
      appointmentTime: event && !event.all_day && !Number.isNaN(new Date(event.start_at).getTime())
        ? new Date(event.start_at).toTimeString().slice(0, 5)
        : "09:00",
      notes: event?.notes || "",
      createdBy: event?.created_by || "",
    });
    setTimeOffModalOpen(true);
  }

  async function saveTimeOff() {
    if (!timeOffDraft.employeeName.trim() || !timeOffDraft.startDate || !timeOffDraft.endDate) {
      notifications.show({ color: "red", title: "Employee and dates required", message: "Enter an employee name and choose a start and end date." });
      return;
    }
    const start = parseCalendarDate(timeOffDraft.startDate);
    let end = parseCalendarDate(timeOffDraft.endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
      notifications.show({ color: "red", title: "Invalid date range", message: "The end date must be on or after the start date." });
      return;
    }
    const employeeName = timeOffDraft.employeeName.trim();
    const employee = employees.find((item) => item.display_name.trim().toLowerCase() === employeeName.toLowerCase());
    const isAppointment = timeOffDraft.category === "Appointment";
    if (isAppointment) {
      const [hour, minute] = String(timeOffDraft.appointmentTime || "09:00").split(":").map(Number);
      if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        notifications.show({ color: "red", title: "Appointment time required", message: "Choose a valid appointment time." });
        return;
      }
      start.setHours(hour, minute, 0, 0);
      end = new Date(start.getTime() + 60 * 60 * 1000);
    } else {
      start.setHours(0, 0, 0, 0);
      end.setHours(23, 59, 59, 999);
    }
    const requiresApproval = !isAdministrator;
    const payload = {
      title: `${employeeName} — ${timeOffDraft.category}`,
      event_type: timeOffDraft.category === "Appointment" ? "Employee Unavailable" : "Time Off",
      event_color: timeOffDraft.category === "Appointment" ? "#22b8cf" : "#f06595",
      start_at: start.toISOString(),
      end_at: end.toISOString(),
      all_day: !isAppointment,
      employee_profile_id: employee?.id || null,
      department: employee?.department || null,
      notes: timeOffDraft.notes.trim() || null,
      requires_approval: requiresApproval,
      status: requiresApproval ? "Pending Approval" : "Scheduled",
      priority: "Normal",
      updated_at: new Date().toISOString(),
    };

    setTimeOffSaving(true);
    try {
      const result = timeOffDraft.id
        ? await supabase
            .from("company_calendar_events")
            .update(payload)
            .eq("id", timeOffDraft.id)
            .select("id, start_at")
            .maybeSingle()
        : await supabase
            .from("company_calendar_events")
            .insert(payload)
            .select("id, start_at")
            .single();
      if (result.error) throw result.error;
      if (!result.data) {
        throw new Error("The calendar entry was not updated. Refresh and try again.");
      }

      notifications.show({
        color: "green",
        title: timeOffDraft.id ? "Time Off Updated" : requiresApproval ? "Time Off Request Sent" : "Time Off Added",
        message: requiresApproval ? "The request is visible on the Outside Work Calendar pending approval." : "The employee time off is now on the Outside Work Calendar.",
      });
      const updatedCalendarDate = parseCalendarDate(result.data.start_at);
      updatedCalendarDate.setHours(12, 0, 0, 0);
      setCalendarMonth(firstOfMonth(updatedCalendarDate));
      setSelectedDay(updatedCalendarDate);
      setTimeOffModalOpen(false);
      await loadSchedule(true);
    } catch (error) {
      notifications.show({ color: "red", title: "Time Off Could Not Be Saved", message: error?.message || "Please try again." });
    } finally {
      setTimeOffSaving(false);
    }
  }

  async function cancelTimeOff(event) {
    if (!event?.id) return;
    if (!isAdministrator && event.created_by !== currentUserId) {
      notifications.show({ color: "red", title: "Permission required", message: "Only the event creator or an Administrator can cancel this time off." });
      return;
    }
    if (!window.confirm(`Cancel ${event.title || "this calendar entry"}?`)) return;
    setTimeOffSaving(true);
    try {
      const { error } = await supabase.from("company_calendar_events")
        .update({ status: "Cancelled", updated_at: new Date().toISOString() })
        .eq("id", event.id);
      if (error) throw error;
      notifications.show({ color: "green", title: "Entry Cancelled", message: "The entry was removed from the Outside Work Calendar." });
      await loadSchedule(true);
    } catch (error) {
      notifications.show({ color: "red", title: "Entry Could Not Be Cancelled", message: error?.message || "Please try again." });
    } finally {
      setTimeOffSaving(false);
    }
  }

  async function deleteTimeOff(event) {
    if (!event?.id) return;
    if (!isAdministrator && event.created_by !== currentUserId) {
      notifications.show({ color: "red", title: "Permission required", message: "Only the event creator or an Administrator can delete this calendar entry." });
      return;
    }
    if (!window.confirm(`Permanently delete ${event.title || "this calendar entry"}? This cannot be undone.`)) return;
    setTimeOffSaving(true);
    try {
      const { data, error } = await supabase
        .from("company_calendar_events")
        .delete()
        .eq("id", event.id)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("The entry was not deleted. Refresh and try again.");
      notifications.show({ color: "green", title: "Entry Deleted", message: "The entry was removed from the calendar." });
      await loadSchedule(true);
    } catch (error) {
      notifications.show({ color: "red", title: "Entry Could Not Be Deleted", message: error?.message || "Please try again." });
    } finally {
      setTimeOffSaving(false);
    }
  }

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule]);

  const entries = useMemo(
    () => buildScheduleEntries(projects, customers),
    [projects, customers]
  );

  const calendarDays = useMemo(() => buildMonthGrid(calendarMonth), [calendarMonth]);
  const calendarEntriesByDay = useMemo(() => {
    const result = {};
    const add = (day, entry) => {
      if (!day) return;
      const key = typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : dateKey(day);
      if (!result[key]) result[key] = [];
      result[key].push(entry);
    };

    prequoteVisits.forEach((visit) => add(visit.requested_visit_date, {
      id: `prequote-${visit.id}`, type: "Estimate Visit", stage: "Estimate Visit", label: `${visit.customer_name || "Potential Customer"} — Estimate Visit`,
      customerName: visit.customer_name || "Potential Customer",
      streetAddress: visit.job_site_address || "Address not entered",
      owner: visit.assigned_estimator || "Unassigned", location: visit.job_site_address || "Address not entered", kind: "visit",
    }));
    entries.forEach((entry) => add(entry.start, {
      id: entry.id, type: entry.type,
      stage: entry.type,
      customerName: getProjectPerson(entry.project, entry.customer),
      streetAddress: entry.project.job_address || getLocation(entry.project),
      label: `${getProjectPerson(entry.project, entry.customer)} — ${entry.eventTitle ? `${entry.eventTitle} (Other)` : entry.type}`,
      owner: getOwner(entry.project), location: getLocation(entry.project), project: entry.project,
      eventDateTime: entry.start,
      eventNotes: entry.eventNotes || entry.project.scheduled_notes || "",
      kind: entry.type === "Installation" ? "install" : entry.type === "Test Fit" ? "test" : entry.type === "Assembly" ? "assembly" : entry.type === "Other" ? "other" : "visit",
      eventTitle: entry.eventTitle,
    }));
    companyTimeOffEvents.forEach((event) => {
      const start = new Date(event.start_at);
      const end = new Date(event.end_at);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
      start.setHours(0, 0, 0, 0);
      end.setHours(0, 0, 0, 0);
      const spanStart = dateKey(start);
      const spanEnd = dateKey(end);
      const employeeName = event.employee_profile?.display_name || event.title?.split(" — ")[0] || "Employee";
      const category = event.title?.split(" — ").slice(1).join(" — ") || event.event_type;
      const isAppointment = category === "Appointment";
      const label = `${employeeName} — ${category}`;
      const day = new Date(start);
      let index = 0;
      while (day <= end) {
        add(day, {
          id: `timeoff-${event.id}-${index}`,
          spanId: `timeoff-span-${event.id}`,
          spanStart,
          spanEnd,
          isMultiDayRange: spanStart < spanEnd,
          type: category,
          stage: category,
          customerName: employeeName,
          label,
          owner: employeeName,
          location: "",
          notes: event.notes || "",
          status: event.status,
          timeOff: event,
          kind: isAppointment ? "appointment" : "timeoff",
        });
        day.setDate(day.getDate() + 1);
        index += 1;
      }
    });

    projects.forEach((project) => {
      if (!project.planned_start_date) return;
      const cleared = isFinanciallyCleared(project);
      const plannedDays = getPlannedCalendarDays(project);
      const rangeStart = String(project.planned_start_date).slice(0, 10);
      const rangeEnd = dateKey(plannedDays[plannedDays.length - 1] || project.planned_start_date);
      plannedDays.forEach((day, index) => {
        const stage = getPlannedProjectStage(project);
        const customerName = getProjectPerson(project, customers[project.customer_id]);
        add(day, {
          id: `planned-${project.id}-${index}`, spanId: `planned-span-${project.id}`,
          spanStart: rangeStart, spanEnd: rangeEnd,
          isMultiDayRange: rangeStart < rangeEnd,
          type: stage, stage, customerName,
          streetAddress: project.job_address || getLocation(project),
          label: `${customerName} — ${stage}`,
          owner: getOwner(project), location: getLocation(project), project, eventDateTime: project.planned_start_date, eventNotes: project.scheduled_notes || project.notes || "", kind: cleared ? "project" : "tentative",
        });
      });
    });
    return result;
  }, [companyTimeOffEvents, customers, entries, prequoteVisits, projects]);

  const unscheduledWork = useMemo(() => [
    ...prequoteVisits
      .filter((visit) => !visit.requested_visit_date)
      .map((visit) => ({
        id: `unscheduled-visit-${visit.id}`, type: "Estimate Visit", label: visit.customer_name || "Potential Customer",
        location: visit.job_site_address || "Address not entered", owner: visit.assigned_estimator || "Unassigned", kind: "visit",
      })),
    ...projects
      .filter((project) =>
        !project.planned_start_date &&
        !project.site_visit_start &&
        !project.test_fit_start &&
        !project.install_start &&
        isFinanciallyCleared(project)
      )
      .map((project) => ({
        id: `unscheduled-project-${project.id}`, type: "Outside Project", label: project.project_name || project.project_number,
        location: getLocation(project), owner: getOwner(project), kind: "project", project,
      })),
  ], [prequoteVisits, projects]);

  const schedulingQueues = useMemo(() => {
    const toItem = (project, stage, color) => ({
      id: `${stage}-${project.id}`,
      label: project.project_name || project.project_number || "Untitled Project",
      location: getLocation(project),
      owner: getOwner(project),
      project,
      stage,
      color,
    });

    return [
      {
        label: "Potential Work",
        description: "Quote sent; customer decision is still pending.",
        color: "blue",
        items: projects.filter((project) => project.quote_status === "Sent" && !project.planned_start_date).map((project) => toItem(project, "Potential", "blue")),
      },
      {
        label: "Awaiting Deposit",
        description: "Approved, but the required deposit has not been received.",
        color: "orange",
        items: projects.filter((project) => project.down_payment_required && !["Received", "Paid"].includes(project.down_payment_status) && ["Approved", "Bypassed"].includes(project.approval_status)).map((project) => toItem(project, "Deposit", "orange")),
      },
      {
        label: "Needs Scheduling",
        description: "Approved and financially cleared; ready for a confirmed date.",
        color: "red",
        items: unscheduledWork.filter((item) => item.project).map((item) => ({ ...item, stage: "Ready", color: "red" })),
      },
      {
        label: "Tentative Holds",
        description: "Capacity is being held, but approval or deposit is not complete.",
        color: "yellow",
        items: projects.filter((project) => project.planned_start_date && !isFinanciallyCleared(project)).map((project) => toItem(project, "Tentative", "yellow")),
      },
      {
        label: "Scheduled",
        description: "Confirmed work with a planned start date.",
        color: "violet",
        items: projects.filter((project) => project.planned_start_date && isFinanciallyCleared(project) && project.status !== "In Progress").map((project) => toItem(project, "Scheduled", "violet")),
      },
      {
        label: "Active",
        description: "Work currently in progress.",
        color: "green",
        items: projects.filter((project) => project.status === "In Progress").map((project) => toItem(project, "Active", "green")),
      },
    ].map((queue) => ({
      ...queue,
      items: [...queue.items].sort((left, right) => {
        const leftRank = Number(left.project?.work_queue_rank || Number.MAX_SAFE_INTEGER);
        const rightRank = Number(right.project?.work_queue_rank || Number.MAX_SAFE_INTEGER);
        const leftDate = new Date(left.project?.due_date || left.project?.target_completion_date || left.project?.planned_start_date || "2999-12-31").getTime();
        const rightDate = new Date(right.project?.due_date || right.project?.target_completion_date || right.project?.planned_start_date || "2999-12-31").getTime();
        return leftRank - rightRank || leftDate - rightDate;
      }),
    }));
  }, [projects, unscheduledWork]);

  const ownerOptions = useMemo(() => {
    const uniqueOwners = new Map();
    entries.forEach((entry) => {
      const owner = String(getOwner(entry.project) || "").trim();
      const key = owner.toLocaleLowerCase();
      if (owner && !uniqueOwners.has(key)) uniqueOwners.set(key, owner);
    });
    return ["All", ...[...uniqueOwners.values()].sort()];
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const term = search.trim().toLowerCase();

    return entries.filter((entry) => {
      const { project, customer, type } = entry;

      if (ownerFilter !== "All" && getOwner(project) !== ownerFilter) {
        return false;
      }

      if (typeFilter !== "All" && type !== typeFilter) {
        return false;
      }

      if (!term) return true;

      const person = getProjectPerson(project, customer);
      const company = getProjectCompany(project, customer, person);
      const searchable = `
        ${getProjectIdentity(project, customer)}
        ${company}
        ${project.project_number || ""}
        ${project.project_type || ""}
        ${project.project_category || ""}
        ${getLocation(project)}
        ${getOwner(project)}
        ${type}
        ${entry.status}
        ${project.scheduled_notes || ""}
      `.toLowerCase();

      return searchable.includes(term);
    });
  }, [entries, ownerFilter, typeFilter, search]);

  const groupedEntries = useMemo(
    () => ({
      "Site Visit": filteredEntries.filter(
        (entry) => entry.type === "Site Visit"
      ),
      "Test Fit": filteredEntries.filter((entry) => entry.type === "Test Fit"),
      Installation: filteredEntries.filter(
        (entry) => entry.type === "Installation"
      ),
      Assembly: filteredEntries.filter((entry) => entry.type === "Assembly"),
      Other: filteredEntries.filter((entry) => entry.type === "Other"),
    }),
    [filteredEntries]
  );

  const counts = useMemo(
    () => ({
      total: entries.length,
      today: entries.filter((entry) => entry.timing.key === "today").length,
      overdue: entries.filter((entry) => entry.timing.key === "overdue").length,
      week: entries.filter((entry) => entry.timing.key === "week").length,
    }),
    [entries]
  );

  function openProject(project) {
    if (setSelectedProject) {
      setSelectedProject(project);
      setPage("projectDetails");
      return;
    }

    setPage("projects");
  }

  function renderScheduleCard(entry) {
    const { project, customer, type, status, start, end, config, timing } =
      entry;
    const TypeIcon = config.icon;
    const person = getProjectPerson(project, customer);
    const company = getProjectCompany(project, customer, person);

    return (
      <Paper
        key={entry.id}
        withBorder
        radius="lg"
        p="lg"
        style={{
          background:
            "linear-gradient(145deg, rgba(20, 25, 30, 0.98), rgba(12, 15, 18, 0.98))",
          borderColor:
            timing.key === "overdue"
              ? "rgba(250, 82, 82, 0.48)"
              : "rgba(255, 255, 255, 0.1)",
          boxShadow:
            timing.key === "overdue"
              ? "0 14px 38px rgba(120, 0, 0, 0.16)"
              : "0 14px 38px rgba(0, 0, 0, 0.18)",
        }}
      >
        <Stack gap="md">
          <Group justify="space-between" align="flex-start" wrap="nowrap">
            <Group gap="sm" wrap="nowrap">
              <ThemeIcon
                size={44}
                radius="md"
                color={config.color}
                variant="light"
              >
                <TypeIcon size={22} />
              </ThemeIcon>

              <Box>
                <Text size="xs" c="dimmed" fw={900} tt="uppercase">
                  {type}
                </Text>
                <Badge
                  mt={4}
                  color={getStatusColor(status)}
                  variant="light"
                >
                  {status}
                </Badge>
              </Box>
            </Group>

            <Badge color={timing.color} variant="filled">
              {timing.label}
            </Badge>
          </Group>

          <Box>
            <Title order={3} c="white" style={{ lineHeight: 1.18 }}>
              {getProjectIdentity(project, customer)}
            </Title>
            <Text size="sm" c="dimmed" mt={6}>
              {[company, project.project_number].filter(Boolean).join(" • ") ||
                "No project reference"}
            </Text>
          </Box>

          <Paper
            withBorder
            radius="md"
            p="md"
            style={{ background: "rgba(255, 255, 255, 0.025)" }}
          >
            <Stack gap="sm">
              <Group gap="sm" align="flex-start" wrap="nowrap">
                <IconClock size={17} color="#ff4d4d" />
                <Box>
                  <Text size="xs" c="dimmed" fw={800} tt="uppercase">
                    Scheduled
                  </Text>
                  <Text size="sm" fw={700}>
                    {formatDateTime(start)}
                  </Text>
                  {end && (
                    <Text size="xs" c="dimmed">
                      Ends {formatDateTime(end)}
                    </Text>
                  )}
                </Box>
              </Group>

              <Group gap="sm" align="flex-start" wrap="nowrap">
                <IconMapPin size={17} color="#ff4d4d" />
                <Box>
                  <Text size="xs" c="dimmed" fw={800} tt="uppercase">
                    Location
                  </Text>
                  <Text size="sm">{getLocation(project)}</Text>
                </Box>
              </Group>

              <Group gap="sm" align="flex-start" wrap="nowrap">
                <IconUser size={17} color="#ff4d4d" />
                <Box>
                  <Text size="xs" c="dimmed" fw={800} tt="uppercase">
                    Assigned
                  </Text>
                  <Text size="sm">{getOwner(project)}</Text>
                </Box>
              </Group>
            </Stack>
          </Paper>

          {project.scheduled_notes && (
            <Box>
              <Text size="xs" c="dimmed" fw={800} tt="uppercase">
                Schedule Notes
              </Text>
              <Text size="sm" mt={4} lineClamp={3}>
                {project.scheduled_notes}
              </Text>
            </Box>
          )}

          <Group justify="space-between" align="center" mt="auto">
            <Text size="xs" c="dimmed">
              Target: {formatDate(project.target_completion_date)}
            </Text>

            <Button
              color="red"
              variant="light"
              rightSection={<IconArrowRight size={17} />}
              onClick={() => openProject(project)}
            >
              Open Project
            </Button>
          </Group>
        </Stack>
      </Paper>
    );
  }

  function renderScheduleGroup(type, title, subtitle) {
    const records = groupedEntries[type];

    if (typeFilter !== "All" && typeFilter !== type) return null;

    return (
      <MWPanel
        title={title}
        subtitle={`${records.length} ${subtitle}`}
        icon={SCHEDULE_TYPES[type].icon}
      >
        {records.length === 0 ? (
          <Paper
            withBorder
            radius="lg"
            p="xl"
            style={{ background: "rgba(255, 255, 255, 0.02)" }}
          >
            <Stack align="center" gap="xs">
              <ThemeIcon
                size={52}
                radius="xl"
                color="gray"
                variant="light"
              >
                <CalendarCheckIcon />
              </ThemeIcon>
              <Text fw={800}>No matching field work</Text>
              <Text c="dimmed" size="sm" ta="center">
                No active {subtitle} match the current filters.
              </Text>
            </Stack>
          </Paper>
        ) : (
          <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing="lg">
            {records.map(renderScheduleCard)}
          </SimpleGrid>
        )}
      </MWPanel>
    );
  }

  function CalendarCheckIcon() {
    return <IconCalendarCheck size={25} />;
  }

  return (
    <Stack gap="lg">
      <style>{FIELD_CALENDAR_STYLES}</style>
      <MWPageHeader
        title="Field Schedule"
        subtitle="Live site visits, test fits, and installation commitments."
        setPage={setPage}
        showBack
        backPage="projects"
        backLabel="Projects"
        showDashboard
      />

      <OutsideWorkspaceNav current="fieldSchedule" setPage={setPage} />

      <MWPanel
        title="Outside Work Calendar"
        subtitle="One monthly view for field work, installations, projects, and employee time off. Click a day to see everything scheduled."
        icon={IconCalendarCheck}
      >
        <Group justify="space-between" mb="md" wrap="wrap">
          <Group gap="xs">
            <Button size="xs" variant="default" aria-label="Previous month" onClick={() => setCalendarMonth((value) => moveMonth(value, -1))}><IconChevronLeft size={16} /></Button>
            <Button size="xs" variant="light" onClick={() => setCalendarMonth(firstOfMonth())}>Today</Button>
            <Button size="xs" variant="default" aria-label="Next month" onClick={() => setCalendarMonth((value) => moveMonth(value, 1))}><IconChevronRight size={16} /></Button>
          </Group>
          <Title order={3}>{calendarMonth.toLocaleDateString("en-US", { month: "long", year: "numeric" })}</Title>
          <Group gap="sm"><Badge color="blue">Site Visit</Badge><Badge color="orange">Test Fit</Badge><Badge color="green">Install</Badge><Badge color="teal">Assembly</Badge><Badge color="grape">Other</Badge><Badge color="pink">Employee Time Off</Badge><Badge color="yellow">Tentative Hold</Badge><Badge color="violet">Confirmed Project</Badge></Group>
          <Button size="xs" variant="light" leftSection={<IconCalendarCheck size={15} />} onClick={() => openTimeOffEditor()}>Add Time Off / Appointment</Button>
        </Group>
        <ScrollArea type="auto">
          <div className="mw-field-calendar">
            {["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((day) => <div className="mw-field-weekday" key={day}>{day}</div>)}
            {Array.from({ length: Math.ceil(calendarDays.length / 7) }, (_, weekIndex) => {
              const weekDays = calendarDays.slice(weekIndex * 7, weekIndex * 7 + 7);
              const firstKey = dateKey(weekDays[0]);
              const lastKey = dateKey(weekDays[6]);
              const spansById = new Map();
              weekDays.forEach((weekDay) => {
                (calendarEntriesByDay[dateKey(weekDay)] || []).forEach((entry) => {
                  if (entry.isMultiDayRange) spansById.set(entry.spanId, entry);
                });
              });
              const scheduledSpans = [...spansById.values()]
                .filter((entry) => entry.spanStart <= lastKey && entry.spanEnd >= firstKey)
                .sort((left, right) => left.spanStart.localeCompare(right.spanStart));
              const laneEnds = [];
              const rangeBars = scheduledSpans.map((entry) => {
                  let startIndex = weekDays.findIndex((weekDay) => dateKey(weekDay) >= entry.spanStart);
                  if (startIndex < 0) startIndex = 0;
                  let endIndex = -1;
                  weekDays.forEach((weekDay, index) => {
                    if (dateKey(weekDay) <= entry.spanEnd) endIndex = index;
                  });
                  endIndex = Math.max(startIndex, endIndex);
                  let lane = laneEnds.findIndex((lastEnd) => lastEnd < startIndex);
                  if (lane < 0) {
                    lane = laneEnds.length;
                    laneEnds.push(endIndex);
                  } else {
                    laneEnds[lane] = endIndex;
                  }
                  return { entry, startIndex, endIndex, lane };
                });
              const laneCount = rangeBars.reduce((max, bar) => Math.max(max, bar.lane + 1), 0);

              return (
                <div className="mw-field-week-row" key={weekIndex}>
                  {weekDays.map((day, columnIndex) => {
                    const key = dateKey(day);
                    const dayEntries = calendarEntriesByDay[key] || [];
                    const inlineEntries = dayEntries.filter((entry) => !entry.isMultiDayRange);
                    return (
                      <div
                        key={key}
                        className={["mw-field-day", day.getMonth() !== calendarMonth.getMonth() ? "outside" : "", key === dateKey(new Date()) ? "today" : ""].filter(Boolean).join(" ")}
                        style={{ gridColumn: columnIndex + 1, gridRow: 1 }}
                        role="button"
                        tabIndex={0}
                        onClick={() => setSelectedDay(day)}
                        onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) setSelectedDay(day); }}
                      >
                        <div className="mw-field-day-head"><span>{day.getDate()}</span><small>{dayEntries.length ? `${dayEntries.length} scheduled` : "Open"}</small></div>
                        <div style={{ marginTop: laneCount * 22 }}>
                          {inlineEntries.slice(0, 4).map((entry) => <div key={entry.id} className={`mw-field-event ${entry.kind}`} title={`${entry.type}: ${entry.label}`}>{entry.label}</div>)}
                          {inlineEntries.length > 4 && <Text size="xs" c="dimmed" mt={4}>+{inlineEntries.length - 4} more</Text>}
                        </div>
                      </div>
                    );
                  })}
                  {rangeBars.map(({ entry, startIndex, endIndex, lane }) => (
                    <div
                      key={`${entry.spanId}-week-${weekIndex}`}
                      className={`mw-field-event ${entry.kind} mw-field-event--range`}
                      style={{
                        left: `calc(${(startIndex * 100) / 7}% + 4px)`,
                        width: `calc(${((endIndex - startIndex + 1) * 100) / 7}% - 8px)`,
                        top: 31 + lane * 22,
                      }}
                      title={`${entry.type}: ${entry.label}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSelectedDay(weekDays[startIndex])}
                      onKeyDown={(event) => { if (["Enter", " "].includes(event.key)) setSelectedDay(weekDays[startIndex]); }}
                    >
                      {entry.label}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </ScrollArea>
        <Paper withBorder radius="md" p="md" mt="md">
          <Group justify="space-between" mb="md" wrap="wrap">
            <div>
              <Text fw={900}>Scheduling Queue</Text>
              <Text size="xs" c="dimmed">See possible work, deposits, open capacity, tentative holds, confirmed dates, and active projects in one place.</Text>
            </div>
            <Button size="xs" variant="light" onClick={() => setPage("quoteCenter")}>New Customer Request</Button>
          </Group>

          <SimpleGrid cols={{ base: 2, md: 3, xl: 6 }} mb="md">
            {schedulingQueues.map((queue) => (
              <Card key={queue.label} withBorder radius="md" p="sm">
                <Text size="xs" c="dimmed" fw={800} tt="uppercase">{queue.label}</Text>
                <Title order={3} c={queue.color}>{queue.items.length}</Title>
              </Card>
            ))}
          </SimpleGrid>

          <Stack gap="sm">
            {schedulingQueues.filter((queue) => queue.items.length).map((queue) => (
              <Card key={queue.label} withBorder radius="md" p="md">
                <Group justify="space-between" mb="sm">
                  <div><Text fw={900}>{queue.label}</Text><Text size="xs" c="dimmed">{queue.description}</Text></div>
                  <Badge color={queue.color}>{queue.items.length}</Badge>
                </Group>
                <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }}>
                  {queue.items.map((item) => (
                    <Paper key={item.id} withBorder radius="md" p="sm">
                      <Text fw={900} size="sm" lh={1.25}>{item.label}</Text>
                      <Group gap="xs" mt={6}>
                        <Badge size="xs" color={item.color || queue.color}>{item.stage || item.type}</Badge>
                        {item.project && <Badge size="xs" color="dark">Work #{item.project.work_queue_rank || "Unranked"}</Badge>}
                      </Group>
                      <Text size="xs" c="dimmed" mt={5}>{item.location}</Text>
                      <Text size="xs" c="dimmed">Owner: {item.owner}</Text>
                      <Button fullWidth size="xs" variant="light" mt="sm" onClick={() => openProject(item.project)}>Open Project</Button>
                    </Paper>
                  ))}
                </SimpleGrid>
              </Card>
            ))}
            {!schedulingQueues.some((queue) => queue.items.length) && <Alert color="green">There is no outside work waiting in the scheduling pipeline.</Alert>}
            {unscheduledWork.some((item) => !item.project) && (
              <Card withBorder radius="md" p="md">
                <Group justify="space-between"><div><Text fw={900}>Estimate Visits to Schedule</Text><Text size="xs" c="dimmed">These are still in the estimate stage and are not confirmed projects.</Text></div><Badge color="blue">{unscheduledWork.filter((item) => !item.project).length}</Badge></Group>
                <Button size="xs" variant="light" mt="sm" onClick={() => setPage("quoteCenter")}>Open Customer Requests</Button>
              </Card>
            )}
          </Stack>
        </Paper>
      </MWPanel>

      <Modal opened={timeOffModalOpen} onClose={() => !timeOffSaving && setTimeOffModalOpen(false)} centered size="md" title={timeOffDraft.id ? "Edit Employee Calendar Entry" : "Add Employee Time Off / Appointment"}>
        <Stack gap="md">
          <TextInput
            label="Employee"
            description="Enter a name. Matching an existing employee will link their profile."
            value={timeOffDraft.employeeName}
            onChange={(event) => { const employeeName = event.currentTarget.value; setTimeOffDraft((current) => ({ ...current, employeeName })); }}
            placeholder="Type employee name"
            required
          />
          <Select
            label="Entry Type"
            data={["Appointment", "Vacation", "Day Off", "Sick Leave", "Personal", "Other"]}
            value={timeOffDraft.category}
            onChange={(value) => setTimeOffDraft((current) => ({ ...current, category: value || "Vacation" }))}
            allowDeselect={false}
          />
          {timeOffDraft.category === "Appointment" ? (
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <DateInput
                label="Appointment Date"
                value={timeOffDraft.startDate}
                onChange={(value) => setTimeOffDraft((current) => ({ ...current, startDate: value, endDate: value }))}
                required
              />
              <TextInput
                type="time"
                label="Appointment Time"
                value={timeOffDraft.appointmentTime}
                onChange={(event) => { const appointmentTime = event.currentTarget.value; setTimeOffDraft((current) => ({ ...current, appointmentTime })); }}
                required
              />
            </SimpleGrid>
          ) : <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <DateInput
              label="Starts"
              value={timeOffDraft.startDate}
              onChange={(value) => setTimeOffDraft((current) => {
                if (!value) return { ...current, startDate: value };
                const currentStart = parseCalendarDate(current.startDate);
                const currentEnd = parseCalendarDate(current.endDate);
                if (!currentStart || Number.isNaN(currentStart.getTime())) {
                  return { ...current, startDate: value };
                }
                if (!currentEnd || Number.isNaN(currentEnd.getTime()) || dateKey(currentStart) === dateKey(currentEnd)) {
                  return { ...current, startDate: value, endDate: value };
                }
                const nextStart = parseCalendarDate(value);
                const dayShift = Math.round((startOfDay(nextStart) - startOfDay(currentStart)) / 86400000);
                const shiftedEnd = new Date(currentEnd);
                shiftedEnd.setDate(shiftedEnd.getDate() + dayShift);
                return { ...current, startDate: value, endDate: dateKey(shiftedEnd) };
              })}
              required
            />
            <DateInput
              label="Through"
              value={timeOffDraft.endDate}
              onChange={(value) => setTimeOffDraft((current) => {
                if (!value) return { ...current, endDate: value };
                const currentStart = parseCalendarDate(current.startDate);
                const currentEnd = parseCalendarDate(current.endDate);
                if (!currentStart || Number.isNaN(currentStart.getTime())) {
                  return { ...current, endDate: value };
                }
                if (!currentEnd || Number.isNaN(currentEnd.getTime()) || dateKey(currentStart) === dateKey(currentEnd)) {
                  return { ...current, startDate: value, endDate: value };
                }
                return { ...current, endDate: value };
              })}
              required
            />
          </SimpleGrid>}
          <Textarea
            label="Notes"
            placeholder="Optional details for the team"
            minRows={2}
            value={timeOffDraft.notes}
            onChange={(event) => { const notes = event.currentTarget.value; setTimeOffDraft((current) => ({ ...current, notes })); }}
          />
          {!isAdministrator && <Alert color="yellow" title="Approval required">This request will appear on the calendar as pending approval.</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setTimeOffModalOpen(false)} disabled={timeOffSaving}>Cancel</Button>
            <Button color="red" onClick={saveTimeOff} loading={timeOffSaving}>{timeOffDraft.id ? "Save Changes" : "Add to Calendar"}</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal opened={Boolean(selectedDay)} onClose={() => setSelectedDay(null)} centered size="lg" title={selectedDay ? <Text size="lg" fw={900} c="gray.0">{selectedDay.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}</Text> : "Scheduled Work"}>
        <Stack gap="sm">
          {selectedDay && <Group justify="flex-end"><Button size="xs" variant="light" leftSection={<IconCalendarCheck size={14} />} onClick={() => openTimeOffEditor(null, selectedDay)}>Add Time Off / Appointment This Day</Button></Group>}
          {selectedDay && (calendarEntriesByDay[dateKey(selectedDay)] || []).length ? (calendarEntriesByDay[dateKey(selectedDay)] || []).map((entry) => (
            <Paper key={entry.id} withBorder radius="md" p="md">
              <Group justify="space-between" align="flex-start">
                <div><Group gap="xs"><Text fw={900}>{entry.customerName || entry.label}</Text><Badge color={entry.kind === "install" ? "green" : entry.kind === "test" ? "orange" : entry.kind === "assembly" ? "teal" : entry.kind === "other" ? "grape" : entry.kind === "timeoff" ? "pink" : entry.kind === "project" ? "violet" : entry.kind === "tentative" ? "yellow" : "blue"}>{entry.stage || entry.type}</Badge>{entry.kind === "tentative" && <Badge color="yellow">Tentative Hold</Badge>}</Group>{entry.eventTitle && <Text size="sm" fw={700}>{entry.eventTitle}</Text>}{!entry.timeOff && formatCalendarTime(entry.eventDateTime) && <Text size="sm" c="dimmed">Scheduled time: {formatCalendarTime(entry.eventDateTime)}</Text>}{!entry.timeOff && <Text size="sm">{entry.streetAddress || entry.location}</Text>}{entry.timeOff && <Text size="sm">{formatDate(entry.timeOff.start_at)}{entry.timeOff.all_day && dateKey(new Date(entry.timeOff.start_at)) !== dateKey(new Date(entry.timeOff.end_at)) ? ` through ${formatDate(entry.timeOff.end_at)}` : ""}{!entry.timeOff.all_day && formatCalendarTime(entry.timeOff.start_at) ? ` · ${formatCalendarTime(entry.timeOff.start_at)}` : ""}</Text>}{entry.timeOff?.status === "Pending Approval" && <Badge color="yellow">Pending Approval</Badge>}{entry.timeOff?.notes && <Text size="sm" style={{ whiteSpace: "pre-line" }}>{entry.timeOff.notes}</Text>}{entry.project && getWorkDescription(entry.project) && <Box><Text size="xs" c="dimmed" fw={800} tt="uppercase">Work details</Text><Text size="sm" mt={2} lineClamp={3} style={{ whiteSpace: "pre-line" }}>{getWorkDescription(entry.project)}</Text></Box>}{!entry.timeOff && entry.eventNotes && <Box><Text size="xs" c="dimmed" fw={800} tt="uppercase" mt="xs">Schedule Notes</Text><Text size="sm" mt={2} style={{ whiteSpace: "pre-line" }}>{entry.eventNotes}</Text></Box>}{!entry.timeOff && <Text size="xs" c="dimmed">Assigned to: {entry.owner}</Text>}</div>
                {entry.timeOff && (isAdministrator || entry.timeOff.created_by === currentUserId) && <Group gap="xs"><Button size="xs" variant="light" onClick={() => openTimeOffEditor(entry.timeOff)}>Edit</Button><Button size="xs" color="red" variant="light" loading={timeOffSaving} onClick={() => cancelTimeOff(entry.timeOff)}>Cancel</Button><Button size="xs" color="red" variant="filled" loading={timeOffSaving} onClick={() => deleteTimeOff(entry.timeOff)}>Delete</Button></Group>}
                {entry.project && <Button size="xs" variant="light" onClick={() => openProject(entry.project)}>Open Project</Button>}
              </Group>
            </Paper>
          )) : <Alert color="green">Nothing is scheduled on this day.</Alert>}
        </Stack>
      </Modal>

      <MWKpiStrip
        items={[
          {
            label: "Active Field Work",
            value: counts.total,
            description: "Scheduled visits, test fits, and installs",
            icon: IconCalendarCheck,
            color: "blue",
          },
          {
            label: "Due Today",
            value: counts.today,
            description: "Requires field execution today",
            icon: IconClock,
            color: "green",
          },
          {
            label: "Overdue",
            value: counts.overdue,
            description: "Past scheduled field time",
            icon: IconAlertTriangle,
            color: "red",
          },
          {
            label: "Next 7 Days",
            value: counts.week,
            description: "Upcoming field commitments",
            icon: IconTruckDelivery,
            color: "violet",
          },
        ]}
        columns={{ base: 1, sm: 2, xl: 4 }}
        compact
      />

      <MWPanel
        title="Schedule Controls"
        subtitle="Find field commitments by customer, project, assignment, or work type."
        icon={IconSearch}
      >
        <SimpleGrid cols={{ base: 1, md: 2, xl: 4 }} spacing="md">
          <TextInput
            label="Search Schedule"
            placeholder="Person, project, company, location..."
            leftSection={<IconSearch size={17} />}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />

          <Select
            label="Assigned To"
            data={ownerOptions}
            value={ownerFilter}
            onChange={(value) => setOwnerFilter(value || "All")}
            allowDeselect={false}
          />

          <Select
            label="Field Work Type"
            data={["All", "Site Visit", "Test Fit", "Installation", "Assembly", "Other"]}
            value={typeFilter}
            onChange={(value) => setTypeFilter(value || "All")}
            allowDeselect={false}
          />

          <Button
            mt={25}
            variant="light"
            color="gray"
            leftSection={<IconRefresh size={18} />}
            loading={refreshing}
            onClick={() => loadSchedule(true)}
          >
            Refresh Schedule
          </Button>
        </SimpleGrid>
      </MWPanel>

      {errorMessage && (
        <Alert
          color="red"
          icon={<IconAlertTriangle size={19} />}
          title="Field Schedule Could Not Load"
        >
          {errorMessage}
        </Alert>
      )}

      {loading ? (
        <Paper withBorder radius="lg" p={60}>
          <Group justify="center">
            <Loader color="red" />
            <Text c="dimmed">Loading scheduled field work...</Text>
          </Group>
        </Paper>
      ) : (
        <>
          {renderScheduleGroup(
            "Site Visit",
            "Site Visits",
            "active site visits"
          )}
          {renderScheduleGroup("Test Fit", "Test Fits", "active test fits")}
          {renderScheduleGroup(
            "Installation",
            "Installations",
            "active installations"
          )}
          {renderScheduleGroup("Assembly", "Assembly", "assembly dates")}
          {renderScheduleGroup("Other", "Other Scheduled Work", "other scheduled events")}
        </>
      )}
    </Stack>
  );
}

export default FieldSchedule;
