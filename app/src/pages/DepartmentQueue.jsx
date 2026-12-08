import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  FileButton,
  Group,
  Image,
  Modal,
  NumberInput,
  Paper,
  Progress,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { DateInput } from "@mantine/dates";
import {
  IconAlertTriangle,
  IconClock,
  IconChevronRight,
  IconDownload,
  IconEdit,
  IconExternalLink,
  IconFlag,
  IconInfoCircle,
  IconHistory,
  IconNotes,
  IconPhoto,
  IconPrinter,
  IconRoute,
  IconTrash,
  IconUserCheck,
} from "@tabler/icons-react";

import { supabase } from "../lib/supabase";
import { getProfileByName } from "../services/notificationService";
import { confirmPlaqueUncheck } from "../lib/plaqueGate";
import MWPageHeader from "../components/ui/MWPageHeader";
import MWSection from "../components/ui/MWSection";
import { notifications } from "@mantine/notifications";
import {
  canonicalStation,
  bypassProductionStep,
  completeProductionStep,
  moveArtworkToStation,
  returnLaserWorkToDesign,
  setArtworkWorkflowStatus,
  SHOP_STATIONS,
  startProductionStep,
} from "../lib/productionWorkflow";
import { selectCurrentArtworkWorkOrder } from "../lib/artworkRoute";
import { deleteOrderImage, uploadOrderImages } from "../services/orderImageService";
import { notifyTeam } from "../services/teamNotificationService";
import { useProjectMoneyPrivacy } from "../components/ProjectMoneyPrivacy";
import { getDesignComplexity } from "../lib/designPriority";


function escapePrintHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatPrintDate(value) {
  if (!value) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString();
}

const PRIORITY_QUEUE_STATIONS = new Set(["Design", "Laser", "Paint/Powder"]);

function queueDateTimestamp(value) {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(String(value))
    ? `${value}T00:00:00`
    : value;
  const timestamp = new Date(normalized).getTime();
  return Number.isNaN(timestamp) ? null : timestamp;
}

function getQueueDueTimestamp(workOrder, detail) {
  const dueDate = detail?.job?.due_date || detail?.project?.due_date || detail?.order?.due_date;
  return queueDateTimestamp(dueDate);
}

function isQueueRush(workOrder, detail) {
  return Boolean(
    detail?.job?.rush ||
    detail?.project?.priority === "Rush" ||
    detail?.order?.rush ||
    ["High", "Rush"].includes(workOrder?.priority)
  );
}

function getStationEnteredTimestamp(workOrder) {
  const enteredAt = workOrder?.station_entered_at || workOrder?.started_at || workOrder?.created_at;
  return queueDateTimestamp(enteredAt) ?? Number.MAX_SAFE_INTEGER;
}

function sortStationQueue(workOrders, detailsByJob = {}, groupByStage = false) {
  return [...workOrders].sort((left, right) => {
    const leftStation = canonicalStation(left.department) || left.department || "";
    const rightStation = canonicalStation(right.department) || right.department || "";

    if (groupByStage && leftStation !== rightStation) {
      const leftStageOrder = SHOP_STATIONS.indexOf(leftStation);
      const rightStageOrder = SHOP_STATIONS.indexOf(rightStation);
      const stageDifference =
        (leftStageOrder < 0 ? Number.MAX_SAFE_INTEGER : leftStageOrder) -
        (rightStageOrder < 0 ? Number.MAX_SAFE_INTEGER : rightStageOrder);
      if (stageDifference !== 0) return stageDifference;
    }

    const leftDetail = detailsByJob[left.production_job_id];
    const rightDetail = detailsByJob[right.production_job_id];
    const leftRush = isQueueRush(left, leftDetail);
    const rightRush = isQueueRush(right, rightDetail);
    if (leftRush !== rightRush) return leftRush ? -1 : 1;

    const leftDue = getQueueDueTimestamp(left, leftDetail);
    const rightDue = getQueueDueTimestamp(right, rightDetail);
    if (leftDue !== rightDue) {
      if (leftDue === null) return 1;
      if (rightDue === null) return -1;
      return leftDue - rightDue;
    }

    const ageDifference = getStationEnteredTimestamp(left) - getStationEnteredTimestamp(right);
    if (ageDifference !== 0) return ageDifference;
    return String(left.work_order_number || left.id).localeCompare(
      String(right.work_order_number || right.id),
      undefined,
      { numeric: true }
    );
  });
}

function getStationQueueReason(workOrder, detail) {
  if (isQueueRush(workOrder, detail)) return "Rush";
  const dueTimestamp = getQueueDueTimestamp(workOrder, detail);
  if (dueTimestamp === null) return "FIFO";
  if (dueTimestamp < new Date().setHours(0, 0, 0, 0)) return "Overdue";
  const dueDate = new Date(dueTimestamp);
  return `Due ${dueDate.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

function referenceImageLabel(image, index) {
  return image?.caption || image?.image_type || `Reference image ${index + 1}`;
}

function isFinishedProductImage(image) {
  return String(image?.image_type || "").trim().toLowerCase() === "finished product";
}

function isDesignSourceFile(image) {
  const type = String(image?.image_type || "").trim().toLowerCase();
  const name = String(image?.caption || "").trim().toLowerCase();
  return type === "design file" || /\.(cdr|dxf|pdf|ai|eps|dwg|plt|svg)$/i.test(name);
}

async function downloadReferenceImage(image, index) {
  const fileName = referenceImageLabel(image, index);
  try {
    const response = await fetch(image.image_url);
    if (!response.ok) throw new Error(`Download failed (${response.status})`);
    const blobUrl = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(blobUrl);
  } catch (error) {
    window.open(image.image_url, "_blank", "noopener,noreferrer");
    notifications.show({
      title: "Opened File",
      message: "The browser opened the file in a new tab so you can save it from there.",
      color: "blue",
    });
  }
}

function parseArtworkItemNotes(value) {
  const sections = { specialInstructions: [], plaqueWriteup: [] };
  let currentSection = "specialInstructions";
  String(value || "").split("\n").map((line) => line.trim()).filter(Boolean).forEach((line) => {
    const match = line.match(/^(special instructions?|plaque write-up|plaque text):\s*(.*)$/i);
    if (match) {
      currentSection = /^special/i.test(match[1]) ? "specialInstructions" : "plaqueWriteup";
      if (match[2]) sections[currentSection].push(match[2]);
      return;
    }
    sections[currentSection].push(line);
  });
  return {
    specialInstructions: sections.specialInstructions.join("\n"),
    plaqueWriteup: sections.plaqueWriteup.join("\n"),
  };
}

function DesignImageGallery({ images, imageHeight = 100, emptyMessage = "No artwork or reference images have been added.", onDelete, deletingImageId }) {
  if (!images?.length) {
    return <Text size="sm" c="dimmed">{emptyMessage}</Text>;
  }

  return (
    <SimpleGrid cols={{ base: 1, xs: 2 }} spacing="sm">
      {images.map((image, index) => {
        const label = referenceImageLabel(image, index);
        return (
          <Card key={image.id || `${image.image_url}-${index}`} withBorder radius="md" p="xs">
            <a href={image.image_url} target="_blank" rel="noreferrer" aria-label={`Open ${label}`}>
              {isDesignSourceFile(image) ? (
                <Paper h={imageHeight} withBorder radius="sm">
                  <Stack align="center" justify="center" h="100%" gap={4}>
                    <IconNotes size={26} />
                    <Text size="xs" fw={700}>Design source file</Text>
                  </Stack>
                </Paper>
              ) : (
                <Image src={image.image_url} alt={label} h={imageHeight} fit="contain" radius="sm" />
              )}
            </a>
            <Group justify="space-between" gap={6} mt="xs" wrap="nowrap">
              <Text size="xs" fw={700} lineClamp={2}>{label}</Text>
              {isFinishedProductImage(image) && <Badge size="xs" color="green" variant="light">Finished</Badge>}
              {isDesignSourceFile(image) && <Badge size="xs" color="violet" variant="light">Design File</Badge>}
            </Group>
            <Group grow gap={6} mt="xs">
              <Button
                component="a"
                href={image.image_url}
                target="_blank"
                rel="noreferrer"
                size="compact-xs"
                variant="light"
                leftSection={<IconExternalLink size={13} />}
              >
                Open
              </Button>
              <Button
                size="compact-xs"
                variant="light"
                color="gray"
                leftSection={<IconDownload size={13} />}
                onClick={() => downloadReferenceImage(image, index)}
              >
                Download
              </Button>
              {onDelete && image.id && (
                <Button
                  size="compact-xs"
                  variant="light"
                  color="red"
                  leftSection={<IconTrash size={13} />}
                  loading={deletingImageId === image.id}
                  disabled={Boolean(deletingImageId && deletingImageId !== image.id)}
                  onClick={() => onDelete(image)}
                >
                  Delete
                </Button>
              )}
            </Group>
          </Card>
        );
      })}
    </SimpleGrid>
  );
}

function SelectedPhotoPreviews({ files }) {
  const [previews, setPreviews] = useState([]);

  useEffect(() => {
    const next = Array.from(files || []).map((file) => ({
      name: file.name,
      url: URL.createObjectURL(file),
    }));
    setPreviews(next);
    return () => next.forEach((preview) => URL.revokeObjectURL(preview.url));
  }, [files]);

  if (!previews.length) return null;
  return (
    <SimpleGrid cols={{ base: 2, sm: 3 }} spacing="xs">
      {previews.map((preview) => (
        <Card key={preview.url} withBorder radius="md" p={6}>
          <Image src={preview.url} alt={preview.name} h={90} fit="contain" radius="sm" />
          <Text size="xs" fw={700} mt={4} lineClamp={1}>{preview.name}</Text>
        </Card>
      ))}
    </SimpleGrid>
  );
}

function DepartmentQueue({
  department,
  setPage,
  setSelectedProductionJob,
  activeUser,
  accessLevel,
  refreshKey = 0,
  onCreateDesign,
  unifiedArtwork = false,
}) {
  const [workOrders, setWorkOrders] = useState([]);
  const [jobDetails, setJobDetails] = useState({});
  const [hotPriorityJobIds, setHotPriorityJobIds] = useState(new Set());
  const [loading, setLoading] = useState(true);
  const [queueFilter, setQueueFilter] = useState("All");
  const [stageFilter, setStageFilter] = useState("All Active Stages");
  const [movingStageId, setMovingStageId] = useState(null);
  const [selectedWorkOrderIds, setSelectedWorkOrderIds] = useState([]);
  const [priorityModalOpen, setPriorityModalOpen] = useState(false);
  const [prioritySaving, setPrioritySaving] = useState(false);
  const [priorityChecklistByJob, setPriorityChecklistByJob] = useState({});
  const [bulkStage, setBulkStage] = useState(null);
  const [bulkMoving, setBulkMoving] = useState(false);
  const [artworkDrafts, setArtworkDrafts] = useState({});
  const [noteTarget, setNoteTarget] = useState(null);
  const [noteText, setNoteText] = useState("");
  const [bypassTarget, setBypassTarget] = useState(null);
  const [bypassReason, setBypassReason] = useState("");
  const [savingAction, setSavingAction] = useState(false);
  const [activityTarget, setActivityTarget] = useState(null);
  const [activities, setActivities] = useState([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [detailTarget, setDetailTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deletingJob, setDeletingJob] = useState(false);
  const [editDesignTarget, setEditDesignTarget] = useState(null);
  const [additionalDesignPhotos, setAdditionalDesignPhotos] = useState([]);
  const [additionalDesignFiles, setAdditionalDesignFiles] = useState([]);
  const [finishedProductPhotos, setFinishedProductPhotos] = useState([]);
  const [deletingImageId, setDeletingImageId] = useState(null);
  const [uploadingFinishedWorkOrderId, setUploadingFinishedWorkOrderId] = useState(null);
  const [designDraft, setDesignDraft] = useState({
    customerName: "",
    workType: "New Design Required",
    fileName: "",
    description: "",
    dueDate: null,
    assignedTo: "",
    priority: "Normal",
    feeRequired: false,
    feePaid: false,
    phone: "",
    email: "",
  });
  const moneyPrivacy = useProjectMoneyPrivacy(activeUser);

  useEffect(() => {
    loadQueue();
  }, [department, refreshKey]);

  async function loadQueue() {
    setLoading(true);

    let query = supabase
      .from("work_orders")
      .select("*")
      .eq("is_active", true);

    if (!unifiedArtwork) {
      query = query
        .eq("department", canonicalStation(department) || department)
        .in("status", ["Ready", "In Progress", "Blocked"]);
    }

    const { data, error } = await query
      .order("production_job_id", { ascending: true })
      .order("step_order", { ascending: true });

    if (error) {
      console.error(error);
      setLoading(false);
      return;
    }

    const { data: hotRows, error: hotRowsError } = await supabase
      .from("artwork_priority_items")
      .select("production_job_id")
      .eq("status", "Open");
    if (hotRowsError) {
      console.error("Could not load Hot Priority markers:", hotRowsError);
      setHotPriorityJobIds(new Set());
    } else {
      setHotPriorityJobIds(new Set((hotRows || []).map((item) => String(item.production_job_id))));
    }

    const rows = data || [];
    const queue = unifiedArtwork
      ? Object.values(rows.reduce((groups, row) => {
          const key = String(row.production_job_id || row.id);
          groups[key] = groups[key] || [];
          groups[key].push(row);
          return groups;
        }, {}))
          .filter((route) => route.some((row) => canonicalStation(row.department) === "Design"))
          .map((route) => {
            const selected = selectCurrentArtworkWorkOrder(route);
            if (!selected) return null;
            const routeNotes = [...new Set(route.map((row) => row.notes).filter(Boolean))].join("\n");
            return routeNotes ? { ...selected, notes: routeNotes } : selected;
          })
          .filter(Boolean)
      : rows;

    setWorkOrders(queue);
    try {
      await loadJobDetails(queue);
    } catch (detailError) {
      console.error("Could not load queue details:", detailError);
      notifications.show({
        title: "Some Project Details Could Not Load",
        message: "The queue is available. Refresh the page to try loading the remaining details again.",
        color: "orange",
      });
    }
    setLoading(false);
  }

  function stationFor(workOrder) {
    return canonicalStation(workOrder?.department) || workOrder?.department || "Unassigned";
  }

  function isDesignStation(workOrder) {
    return stationFor(workOrder) === "Design";
  }

  function currentWorkflowStatus(workOrder) {
    const order = jobDetails[workOrder.production_job_id]?.order;
    if (order?.status === "Completed") {
      return order?.fulfillment_method === "Pickup" ? "Completed — Picked Up" : "Completed — Shipped";
    }
    if (order?.status === "Ready for Pickup") return "Waiting for Customer Pickup";
    if (order?.status === "Ready to Ship") return "Ready to Ship";
    if (order?.design_status === "Awaiting Customer Approval") return "Awaiting Customer Approval";
    return workOrder.status;
  }

  function updateArtworkDraft(workOrder, field, value) {
    if (value === null || value === undefined) return;
    const order = jobDetails[workOrder.production_job_id]?.order;
    const job = jobDetails[workOrder.production_job_id]?.job;
    setArtworkDrafts((current) => ({
      ...current,
      [workOrder.id]: {
        stage: current[workOrder.id]?.stage ?? stationFor(workOrder),
        status: current[workOrder.id]?.status ?? currentWorkflowStatus(workOrder),
        salePrice: current[workOrder.id]?.salePrice ?? Number(order?.total_amount || 0),
        plaqueRequired: current[workOrder.id]?.plaqueRequired ?? Boolean(job?.plaque_required),
        ...(field === "stage" && value !== "Design" &&
          (current[workOrder.id]?.status ?? currentWorkflowStatus(workOrder)) === "Awaiting Customer Approval"
          ? { status: "Ready" }
          : {}),
        [field]: value,
      },
    }));
  }

  function artworkDraft(workOrder) {
    const order = jobDetails[workOrder.production_job_id]?.order;
    const job = jobDetails[workOrder.production_job_id]?.job;
    const savedDraft = artworkDrafts[workOrder.id];
    if (!savedDraft) return {
      stage: stationFor(workOrder),
      status: currentWorkflowStatus(workOrder),
      salePrice: Number(order?.total_amount || 0),
      plaqueRequired: Boolean(job?.plaque_required),
    };
    const validStatuses = artworkStatusOptions({
      ...workOrder,
      department: SHOP_STATIONS.includes(savedDraft.stage) ? savedDraft.stage : stationFor(workOrder),
    });
    return {
      stage: SHOP_STATIONS.includes(savedDraft.stage) ? savedDraft.stage : stationFor(workOrder),
      status: validStatuses.includes(savedDraft.status) ? savedDraft.status : currentWorkflowStatus(workOrder),
      salePrice: Number(savedDraft.salePrice || 0),
      plaqueRequired: savedDraft.plaqueRequired ?? Boolean(job?.plaque_required),
    };
  }

  function artworkDraftChanged(workOrder) {
    const draft = artworkDraft(workOrder);
    const order = jobDetails[workOrder.production_job_id]?.order;
    const job = jobDetails[workOrder.production_job_id]?.job;
    return draft.stage !== stationFor(workOrder) ||
      draft.status !== currentWorkflowStatus(workOrder) ||
      Number(draft.salePrice || 0) !== Number(order?.total_amount || 0) ||
      Boolean(draft.plaqueRequired) !== Boolean(job?.plaque_required);
  }

  async function applyArtworkUpdate(workOrder, draft, blockedNote = "") {
    if (!SHOP_STATIONS.includes(draft.stage)) {
      throw new Error("Choose a valid Stage before saving this artwork job.");
    }
    const currentStage = stationFor(workOrder);
    const currentStatus = currentWorkflowStatus(workOrder);
    const order = jobDetails[workOrder.production_job_id]?.order;
    const job = jobDetails[workOrder.production_job_id]?.job;
    const statusChanged = draft.status !== currentStatus;
    const stageChanged = draft.stage !== currentStage;
    const priceChanged = Number(draft.salePrice || 0) !== Number(order?.total_amount || 0);
    const plaqueChanged = Boolean(draft.plaqueRequired) !== Boolean(job?.plaque_required);
    const terminalStatus = [
      "Waiting for Customer Pickup",
      "Ready to Ship",
      "Completed — Picked Up",
      "Completed — Shipped",
    ].includes(draft.status);
    const shouldSetStatus = statusChanged || (stageChanged && !terminalStatus && draft.status !== "Ready");
    let targetWorkOrderId = workOrder.id;

    if (stageChanged && !terminalStatus) {
      const moveResult = await moveArtworkToStation(
        workOrder.id,
        draft.stage,
        activeUser,
        `Moved from ${currentStage} to ${draft.stage} from the Artwork Workflow.`
      );
      targetWorkOrderId = moveResult?.work_order_id || workOrder.id;
    }
    if (stageChanged && draft.stage === "Laser" && order?.id && order.design_status === "Awaiting Customer Approval") {
      const approvalNote = `Customer approval confirmed during Laser handoff by ${activeUser || "Administrator"} on ${new Date().toLocaleString()}.`;
      const { error: approvalError } = await supabase
        .from("customer_orders")
        .update({
          status: "In Laser",
          design_status: "Customer Approved",
          design_notes: [order.design_notes, approvalNote].filter(Boolean).join("\n"),
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id);
      if (approvalError) throw approvalError;
    }

    if (shouldSetStatus) {
      await setArtworkWorkflowStatus(
        targetWorkOrderId,
        draft.status,
        activeUser,
        draft.status === "Blocked"
          ? blockedNote
          : `Status changed to ${draft.status} from the Artwork Workflow.`
      );
    }

    if (priceChanged) {
      if (!order?.id) throw new Error("This artwork job is not linked to a customer order, so its sale price could not be saved.");
      const { error: priceError } = await supabase
        .from("customer_orders")
        .update({ total_amount: Number(draft.salePrice || 0), updated_at: new Date().toISOString() })
        .eq("id", order.id);
      if (priceError) throw priceError;
    }

    if (plaqueChanged) {
      if (!workOrder.production_job_id) throw new Error("This artwork card is not linked to a production job, so its plaque setting could not be saved.");
      const { error: plaqueError } = await supabase
        .from("production_jobs")
        .update({ plaque_required: Boolean(draft.plaqueRequired) })
        .eq("id", workOrder.production_job_id);
      if (plaqueError) throw plaqueError;
    }

    return { stageChanged, statusChanged, priceChanged, plaqueChanged };
  }

  async function saveArtworkUpdate(workOrder) {
    if (savingAction || movingStageId || !artworkDraftChanged(workOrder)) return;
    const draft = artworkDraft(workOrder);
    const stageChanged = draft.stage !== stationFor(workOrder);
    let blockedNote = "";

    if (draft.status === "Blocked") {
      blockedNote = window.prompt("Why is this artwork blocked?", "") || "";
      if (!blockedNote.trim()) return;
    }
    if (draft.status !== currentWorkflowStatus(workOrder) &&
        ["Completed — Picked Up", "Completed — Shipped"].includes(draft.status) &&
        !window.confirm(`Mark this artwork ${draft.status.toLowerCase()} and move it to the archive?`)) return;

    setSavingAction(true);
    setMovingStageId(stageChanged ? workOrder.id : null);
    try {
      await applyArtworkUpdate(workOrder, draft, blockedNote);

      notifications.show({
        title: "Artwork Updated",
        message: "Stage, status, plaque requirement, and final sale price were saved. Images, files, notes, and history stayed with the job.",
        color: "green",
      });
      setDetailTarget(null);
      setArtworkDrafts((current) => {
        const next = { ...current };
        delete next[workOrder.id];
        return next;
      });

      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Artwork Could Not Be Updated",
        message: error?.message || "Please try again.",
        color: "red",
      });
    } finally {
      setSavingAction(false);
      setMovingStageId(null);
    }
  }

  async function saveAllArtworkUpdates() {
    if (savingAction || movingStageId) return;
    const changedOrders = workOrders.filter(artworkDraftChanged);
    if (changedOrders.length === 0) return;

    const completedCount = changedOrders.filter((workOrder) =>
      artworkDraft(workOrder).status !== currentWorkflowStatus(workOrder) &&
      ["Completed — Picked Up", "Completed — Shipped"].includes(artworkDraft(workOrder).status)
    ).length;
    if (completedCount > 0 && !window.confirm(
      `${completedCount} item${completedCount === 1 ? " will" : "s will"} be marked completed and moved to the archive. Save all changes?`
    )) return;

    const blockedNotes = {};
    for (const workOrder of changedOrders) {
      if (artworkDraft(workOrder).status !== "Blocked") continue;
      const reason = window.prompt(
        `Why is ${workOrder.work_order_number || "this artwork"} blocked?`,
        ""
      ) || "";
      if (!reason.trim()) return;
      blockedNotes[workOrder.id] = reason.trim();
    }

    setSavingAction(true);
    const successfulIds = [];
    const failed = [];
    for (const workOrder of changedOrders) {
      try {
        await applyArtworkUpdate(workOrder, artworkDraft(workOrder), blockedNotes[workOrder.id]);
        successfulIds.push(workOrder.id);
      } catch (error) {
        failed.push({ workOrder, error });
      }
    }

    try {
      setArtworkDrafts((current) => {
        const next = { ...current };
        successfulIds.forEach((id) => delete next[id]);
        return next;
      });
      await loadQueue();
      notifications.show({
        title: failed.length ? "Some Artwork Needs Attention" : "All Artwork Changes Saved",
        message: failed.length
          ? `${successfulIds.length} updated; ${failed.length} could not be updated and remain pending.`
          : `${successfulIds.length} artwork item${successfulIds.length === 1 ? " was" : "s were"} updated together.`,
        color: failed.length ? "orange" : "green",
      });
    } finally {
      setSavingAction(false);
    }
  }

  function artworkStatusOptions(workOrder) {
    return [
      "Ready",
      "In Progress",
      "Needs Plaque",
      "Blocked",
      ...(isDesignStation(workOrder) ? ["Awaiting Customer Approval"] : []),
      "Waiting for Customer Pickup",
      "Ready to Ship",
      "Completed — Picked Up",
      "Completed — Shipped",
    ];
  }

  async function loadJobDetails(workOrderList) {
    const productionJobIds = [
      ...new Set(
        workOrderList
          .map((workOrder) => workOrder.production_job_id)
          .filter(Boolean)
      ),
    ];

    if (productionJobIds.length === 0) {
      setJobDetails({});
      return;
    }

    const { data: jobs = [], error: jobsError } = await supabase
      .from("production_jobs")
      .select("*")
      .in("id", productionJobIds);
    if (jobsError) throw jobsError;

    const orderIds = [...new Set(jobs.map((job) => job.customer_order_id).filter(Boolean))];
    const projectIds = [...new Set(jobs.map((job) => job.project_id).filter(Boolean))];
    const materialSourceIds = [...new Set(jobs.flatMap((job) => [job.id, job.customer_order_id]).filter(Boolean).map(String))];

    const [ordersResult, itemsResult, imagesResult, projectsResult, materialsResult] = await Promise.all([
      orderIds.length ? supabase.from("customer_orders").select("*").in("id", orderIds) : Promise.resolve({ data: [], error: null }),
      orderIds.length ? supabase.from("customer_order_items").select("*").in("order_id", orderIds) : Promise.resolve({ data: [], error: null }),
      orderIds.length ? supabase.from("customer_order_reference_images").select("*").in("customer_order_id", orderIds).order("sort_order", { ascending: true }) : Promise.resolve({ data: [], error: null }),
      projectIds.length ? supabase.from("projects").select("*").in("id", projectIds) : Promise.resolve({ data: [], error: null }),
      materialSourceIds.length ? supabase.from("material_requests").select("*").in("source_id", materialSourceIds).order("created_at", { ascending: false }) : Promise.resolve({ data: [], error: null }),
    ]);
    const batchError = [ordersResult, itemsResult, imagesResult, projectsResult, materialsResult].find((result) => result.error)?.error;
    if (batchError) throw batchError;

    const orders = ordersResult.data || [];
    const items = itemsResult.data || [];
    const images = imagesResult.data || [];
    const projects = projectsResult.data || [];
    const materials = materialsResult.data || [];
    const customerIds = [...new Set([
      ...jobs.map((job) => job.customer_id),
      ...orders.map((order) => order.customer_id),
      ...projects.map((project) => project.customer_id),
    ].filter(Boolean))];
    const productIds = [...new Set(items.map((item) => item.product_template_id).filter(Boolean))];

    const [customersResult, productsResult] = await Promise.all([
      customerIds.length ? supabase.from("customers").select("*").in("id", customerIds) : Promise.resolve({ data: [], error: null }),
      productIds.length ? supabase.from("product_templates").select("*").in("id", productIds) : Promise.resolve({ data: [], error: null }),
    ]);
    const relatedError = customersResult.error || productsResult.error;
    if (relatedError) throw relatedError;

    const byId = (rows) => Object.fromEntries((rows || []).map((row) => [String(row.id), row]));
    const ordersById = byId(orders);
    const projectsById = byId(projects);
    const customersById = byId(customersResult.data);
    const productsById = byId(productsResult.data);
    const details = {};

    jobs.forEach((job) => {
      const order = ordersById[String(job.customer_order_id)] || null;
      const project = projectsById[String(job.project_id)] || null;
      const jobItems = items.filter((item) => String(item.order_id) === String(job.customer_order_id));
      const resolvedCustomerId = job.customer_id || order?.customer_id || project?.customer_id;
      const sourceIds = new Set([job.id, job.customer_order_id].filter(Boolean).map(String));
      details[job.id] = {
        job,
        customer: customersById[String(resolvedCustomerId)] || null,
        order,
        items: jobItems,
        products: jobItems.map((item) => productsById[String(item.product_template_id)]).filter(Boolean),
        project,
        images: images.filter((image) => String(image.customer_order_id) === String(job.customer_order_id)),
        materials: materials.filter((material) => sourceIds.has(String(material.source_id))),
      };
    });

    setJobDetails(details);
  }

  function getCustomerName(customer) {
    if (!customer) return "No customer";

    return (
      `${customer.first_name || ""} ${customer.last_name || ""}`.trim() ||
      customer.company_name ||
      "Unnamed Customer"
    );
  }

  function getCustomerCompany(customer) {
    if (!customer?.company_name) return "";
    return customer.company_name === getCustomerName(customer)
      ? ""
      : customer.company_name;
  }

  function getProductNames(items, products) {
    const productMap = Object.fromEntries(
      (products || []).map((product) => [product.id, product])
    );
    const names = (items || [])
      .map(
        (item) =>
          productMap[item.product_template_id]?.name ||
          item.item_name ||
          item.description ||
          item.notes
      )
      .filter(Boolean);

    return names.length
      ? [...new Set(names)].join(", ")
      : "Unspecified Product";
  }

  function formatDate(value) {
    if (!value) return "Not set";

    const parsed = new Date(`${value}T12:00:00`);
    if (Number.isNaN(parsed.getTime())) return value;

    return parsed.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function getStatusColor(status) {
    if (status === "Ready") return "blue";
    if (status === "In Progress") return "green";
    if (status === "Blocked") return "red";
    return "gray";
  }

  function getStationAge(workOrder) {
    const enteredAt = workOrder.station_entered_at || workOrder.started_at || workOrder.created_at;
    if (!enteredAt) return "Station time unavailable";
    const elapsedHours = Math.max(0, Math.floor((Date.now() - new Date(enteredAt).getTime()) / 3600000));
    if (elapsedHours < 1) return "Entered this hour";
    if (elapsedHours < 24) return `${elapsedHours}h in station`;
    const days = Math.floor(elapsedHours / 24);
    const hours = elapsedHours % 24;
    return `${days}d${hours ? ` ${hours}h` : ""} in station`;
  }

  function getDesignWorkDetails(order) {
    const lines = String(order?.design_notes || "").split("\n").map((line) => line.trim()).filter(Boolean);
    const fileLine = lines.find((line) => line.toLowerCase().startsWith("design file:"));
    const complexity = getDesignComplexity({ order });
    return {
      workType: lines[0] || "",
      fileName: fileLine ? fileLine.slice(fileLine.indexOf(":") + 1).trim() : "",
      description: lines
        .slice(1)
        .filter((line) => !line.toLowerCase().startsWith("design file:"))
        .join("\n"),
      color: complexity.color,
      easeLabel: complexity.label,
    };
  }

  function toDateInputValue(value) {
    if (!value) return null;
    const parsed = new Date(`${String(value).slice(0, 10)}T12:00:00`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function toDateString(value) {
    if (!value) return null;
    if (typeof value === "string") return value.slice(0, 10);
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function openDesignEditor(workOrder) {
    const detail = jobDetails[workOrder.production_job_id];
    const designWork = getDesignWorkDetails(detail?.order);
    setDesignDraft({
      customerName: detail?.order?.artwork_customer_name || detail?.project?.contact_name || getCustomerName(detail?.customer),
      workType: designWork.workType || "New Design Required",
      fileName: designWork.fileName || "",
      description: designWork.description || "",
      dueDate: toDateInputValue(detail?.job?.due_date),
      assignedTo: workOrder.assigned_to || "",
      priority: workOrder.priority || "Normal",
      feeRequired: Boolean(detail?.order?.design_fee_required),
      feePaid: Boolean(
        detail?.order?.design_fee_paid ||
        detail?.order?.design_fee_status === "Paid"
      ),
      phone: detail?.order?.artwork_customer_phone || "",
      email: detail?.order?.artwork_customer_email || "",
    });
    setAdditionalDesignPhotos([]);
    setAdditionalDesignFiles([]);
    setFinishedProductPhotos([]);
    setEditDesignTarget(workOrder);
  }

  async function removeOrderImage(image) {
    if (!image?.id || deletingImageId) return;
    const label = referenceImageLabel(image, 0);
    if (!window.confirm(`Delete “${label}” from this job? This permanently removes the image.`)) return;

    setDeletingImageId(image.id);
    try {
      await deleteOrderImage(image);
      notifications.show({
        title: "Image Deleted",
        message: `${label} was removed from this job.`,
        color: "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Image Could Not Be Deleted",
        message: error?.message || "Please try again.",
        color: "red",
      });
    } finally {
      setDeletingImageId(null);
    }
  }

  async function uploadDesignPhotos(files, imageType) {
    if (!editDesignTarget || files.length === 0 || savingAction) return;
    const detail = jobDetails[editDesignTarget.production_job_id];
    if (!detail?.order?.id) {
      notifications.show({
        title: "File Could Not Be Added",
        message: "This design job is not linked to a customer order.",
        color: "red",
      });
      return;
    }

    setSavingAction(true);
    try {
      await uploadOrderImages(detail.order.id, files, imageType);
      const isFile = imageType === "Design File";
      const isFinished = imageType === "Finished Product";
      notifications.show({
        title: isFile ? "Design File Attached" : isFinished ? "Finished Product Photos Added" : "Design Photos Added",
        message: isFile
          ? `${files.length} design file${files.length === 1 ? " was" : "s were"} linked to this job.`
          : `${files.length} photo${files.length === 1 ? " was" : "s were"} added to this job. Existing images were kept.`,
        color: "green",
      });
      if (isFinished) setFinishedProductPhotos([]);
      else if (isFile) setAdditionalDesignFiles([]);
      else setAdditionalDesignPhotos([]);
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "File Could Not Be Added",
        message: error?.message || "Please try the upload again.",
        color: "red",
      });
    } finally {
      setSavingAction(false);
    }
  }

  async function uploadFinishedPhotosFromCard(workOrder, selectedFiles) {
    const files = Array.from(selectedFiles || []);
    if (!files.length || uploadingFinishedWorkOrderId) return;
    const detail = jobDetails[workOrder.production_job_id];
    if (!detail?.order?.id) {
      notifications.show({
        title: "Finished Photos Could Not Be Added",
        message: "This artwork job is not linked to a customer order.",
        color: "red",
      });
      return;
    }

    setUploadingFinishedWorkOrderId(workOrder.id);
    try {
      await uploadOrderImages(detail.order.id, files, "Finished Product");
      await loadQueue();
      notifications.show({
        title: "Finished Product Photos Added",
        message: `${files.length} finished photo${files.length === 1 ? " is" : "s are"} now saved with this artwork job.`,
        color: "green",
      });
    } catch (error) {
      notifications.show({
        title: "Finished Photos Could Not Be Added",
        message: error?.message || "Please try the upload again.",
        color: "red",
      });
    } finally {
      setUploadingFinishedWorkOrderId(null);
    }
  }

  async function saveDesignJob() {
    if (!editDesignTarget || savingAction) return;
    const detail = jobDetails[editDesignTarget.production_job_id];
    if (!designDraft.customerName.trim()) {
      notifications.show({
        title: "Customer Name Required",
        message: "Enter the customer or order name for this design job.",
        color: "orange",
      });
      return;
    }
    const designNotes = [
      designDraft.workType,
      designDraft.fileName.trim()
        ? `Design file: ${designDraft.fileName.trim()}`
        : "",
      designDraft.description.trim(),
    ].filter(Boolean).join("\n");
    const designUpdatedAt = new Date().toISOString();

    setSavingAction(true);
    try {
      const updates = [
        supabase.from("work_orders").update({
          assigned_to: designDraft.assignedTo.trim() || null,
          priority: designDraft.priority,
        }).eq("id", editDesignTarget.id),
        supabase.from("production_jobs").update({
          due_date: toDateString(designDraft.dueDate),
        }).eq("id", editDesignTarget.production_job_id),
        supabase.from("artwork_priority_items").update({
          due_date: toDateString(designDraft.dueDate),
          updated_at: new Date().toISOString(),
        }).eq("production_job_id", editDesignTarget.production_job_id).eq("status", "Open"),
      ];

      if (detail?.order?.id && detail.items?.length === 1 && detail.items[0].id) {
        updates.push(
          supabase.from("customer_order_items").update({ description: designDraft.description.trim() || null })
            .eq("id", detail.items[0].id)
            .eq("order_id", detail.order.id)
        );
      }

      if (detail?.order?.id) {
        updates.push(
          supabase.from("customer_orders").update({
            artwork_customer_name: designDraft.customerName.trim(),
            artwork_customer_phone: designDraft.phone.trim() || null,
            artwork_customer_email: designDraft.email.trim() || null,
            design_notes: designNotes,
            design_updated_at: designUpdatedAt,
            design_updated_by: activeUser || null,
            updated_at: designUpdatedAt,
            design_fee_required: designDraft.feeRequired,
            design_fee_paid: designDraft.feeRequired && designDraft.feePaid,
            design_fee_status: !designDraft.feeRequired
              ? "Not Required"
              : designDraft.feePaid ? "Paid" : "Pending",
          }).eq("id", detail.order.id)
        );
      }

      const results = await Promise.all(updates);
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;

      notifications.show({
        title: "Design Job Updated",
        message: "The artwork request and queue information were saved.",
        color: "green",
      });
      setEditDesignTarget(null);
      setDetailTarget(null);
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Design Job Could Not Be Updated",
        message: error?.message || "Please try again.",
        color: "red",
      });
    } finally {
      setSavingAction(false);
    }
  }

  function isPastDue(value) {
    if (!value) return false;
    const dueDate = new Date(`${value}T23:59:59`);
    return !Number.isNaN(dueDate.getTime()) && dueDate < new Date();
  }

  async function updateWorkOrder(workOrder, changes, title, message) {
    const { error } = await supabase.from("work_orders").update(changes).eq("id", workOrder.id);
    if (error) {
      notifications.show({ title: "Update Failed", message: error.message, color: "red" });
      return;
    }
    await supabase.from("work_order_activity").insert({
      work_order_id: workOrder.id,
      production_job_id: workOrder.production_job_id,
      event_type: title,
      from_status: workOrder.status,
      to_status: changes.status || workOrder.status,
      from_department: workOrder.department,
      to_department: workOrder.department,
      actor: activeUser || "Production Team",
      notes: changes.blocked_reason || message,
    });
    notifications.show({ title, message, color: "green" });
    await loadQueue();
  }

  async function openHistory(workOrder) {
    setActivityTarget(workOrder);
    setActivityLoading(true);
    const { data, error } = await supabase
      .from("work_order_activity")
      .select("*")
      .eq("work_order_id", workOrder.id)
      .order("created_at", { ascending: false });
    if (error) {
      notifications.show({ title: "History Could Not Load", message: error.message, color: "red" });
      setActivities([]);
    } else {
      setActivities(data || []);
    }
    setActivityLoading(false);
  }

  async function saveNote() {
    if (!noteTarget || !noteText.trim() || savingAction) return;
    setSavingAction(true);
    try {
      const detail = jobDetails[noteTarget.production_job_id];
      const attributedNote = `${activeUser || "Production Team"}: ${noteText.trim()}`;
      const nextWorkOrderNotes = [noteTarget.notes, attributedNote]
        .filter(Boolean)
        .join("\n");
      const nextJobNotes = [detail?.job?.notes, attributedNote]
        .filter(Boolean)
        .join("\n");

      const updates = [
        supabase.from("work_orders").update({ notes: nextWorkOrderNotes }).eq("id", noteTarget.id),
      ];
      if (noteTarget.production_job_id) {
        updates.push(
          supabase.from("production_jobs").update({ notes: nextJobNotes }).eq("id", noteTarget.production_job_id)
        );
      }
      const results = await Promise.all(updates);
      const failed = results.find((result) => result.error);
      if (failed?.error) throw failed.error;

      const { error: activityError } = await supabase.from("work_order_activity").insert({
        work_order_id: noteTarget.id,
        production_job_id: noteTarget.production_job_id,
        event_type: "Station Note Added",
        from_status: noteTarget.status,
        to_status: noteTarget.status,
        from_department: noteTarget.department,
        to_department: noteTarget.department,
        actor: activeUser || "Production Team",
        notes: noteText.trim(),
      });
      if (activityError) throw activityError;

      setNoteTarget(null);
      setNoteText("");
      notifications.show({
        title: "Job Note Saved",
        message: "The note is now visible on this item and will follow it through every station.",
        color: "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Note Could Not Be Saved",
        message: error?.message || "Please try again.",
        color: "red",
      });
    } finally {
      setSavingAction(false);
    }
  }

  async function confirmBypass() {
    if (!bypassTarget || !bypassReason.trim() || savingAction) return;
    setSavingAction(true);
    try {
      const result = await bypassProductionStep(
        bypassTarget.id,
        activeUser,
        bypassReason.trim()
      );
      notifications.show({
        title: "Administrator Bypass Recorded",
        message: result?.completed
          ? "The production route is complete."
          : `${result?.next_department || "The next station"} is now ready.`,
        color: "orange",
      });
      setBypassTarget(null);
      setBypassReason("");
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Station Could Not Be Bypassed",
        message: error?.message || "The bypass could not be recorded.",
        color: "red",
      });
    } finally {
      setSavingAction(false);
    }
  }

  async function claimWorkOrder(workOrder) {
    await updateWorkOrder(
      workOrder,
      { assigned_to: activeUser || "Production Team" },
      "Work Assigned",
      `${workOrder.work_order_number} is now assigned to ${activeUser || "Production Team"}.`
    );
  }

  async function blockWorkOrder(workOrder) {
    const reason = window.prompt("Why is this work blocked?");
    if (!reason?.trim()) return;
    await updateWorkOrder(
      workOrder,
      { status: "Blocked", blocked_reason: reason.trim(), assigned_to: workOrder.assigned_to || activeUser || null },
      "Work Blocked",
      "The issue is visible in this station queue until it is resolved."
    );
  }

  async function resumeWorkOrder(workOrder) {
    await updateWorkOrder(
      workOrder,
      { status: workOrder.started_at ? "In Progress" : "Ready", blocked_reason: null },
      "Work Resumed",
      "The blocker has been cleared."
    );
  }

  async function togglePriority(workOrder) {
    const nextPriority = workOrder.priority === "High" ? "Normal" : "High";
    await updateWorkOrder(
      workOrder,
      { priority: nextPriority },
      "Priority Updated",
      `${workOrder.work_order_number} is now ${nextPriority.toLowerCase()} priority.`
    );
  }

  async function openProductionJob(workOrder) {
    const detail = jobDetails[workOrder.production_job_id];

    if (detail?.job) {
      setSelectedProductionJob(detail.job);
      setPage("productionJobDetails");
      return;
    }

    const { data, error } = await supabase
      .from("production_jobs")
      .select("*")
      .eq("id", workOrder.production_job_id)
      .single();

    if (error) {
      console.error(error);
      return;
    }

    setSelectedProductionJob(data);
    setPage("productionJobDetails");
  }

  async function startWorkOrder(workOrder) {
    const order = jobDetails[workOrder.production_job_id]?.order;
    if (
      isDesignStation(workOrder) &&
      order?.design_fee_required &&
      !order?.design_fee_paid &&
      order?.design_fee_status !== "Paid"
    ) {
      notifications.show({
        title: "Design Fee Is Still Pending",
        message: "Record the $50 design fee before starting this new design.",
        color: "orange",
      });
      return;
    }
    try {
      await startProductionStep(workOrder.id, activeUser);
      let designStatusWarning = "";
      if (isDesignStation(workOrder) && order?.id) {
        const note = `Design started by ${activeUser || "Design Team"} on ${new Date().toLocaleString()}.`;
        const { error: orderError } = await supabase
          .from("customer_orders")
          .update({
            status: "In Design",
            design_status: "In Progress",
            design_notes: [order.design_notes, note].filter(Boolean).join("\n"),
          })
          .eq("id", order.id);
        if (orderError) designStatusWarning = " The work started, but the customer-order design label could not be synchronized.";
      }
      notifications.show({
        title: "Work Started",
        message: `${workOrder.work_order_number} is now in progress.${designStatusWarning}`,
        color: designStatusWarning ? "orange" : "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Could Not Start Work",
        message: error.message,
        color: "red",
      });
    }
  }

  async function submitDesignForApproval(workOrder, file = null) {
    const detail = jobDetails[workOrder.production_job_id];
    if (!detail?.order?.id) return;
    try {
      if (file) await uploadOrderImages(detail.order.id, [file], "Design Proof");
      const note = `${file ? "Design proof submitted" : "Design marked complete"} by ${activeUser || "Design Team"} on ${new Date().toLocaleString()}.`;
      const { error } = await supabase
        .from("customer_orders")
        .update({
          status: "Awaiting Customer Approval",
          design_status: "Awaiting Customer Approval",
          design_notes: [detail.order.design_notes, note].filter(Boolean).join("\n"),
        })
        .eq("id", detail.order.id);
      if (error) throw error;
      await notifyTeam({
        names: ["Dan"],
        title: "Artwork Is Ready for Customer Approval",
        message: `${detail.order.order_number || "Artwork order"} has a new proof ready for approval.`,
        sourceId: detail.order.id,
        targetPage: "designQueue",
        priority: "High",
      }).catch(console.warn);
      notifications.show({
        title: "Design Complete — Customer Approval Needed",
        message: file
          ? "The proof is saved. An administrator must confirm customer approval before Laser."
          : "The design moved to Customer Approval. A proof can still be attached from the job record.",
        color: "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Could Not Submit Design",
        message: error?.message || "The proof could not be submitted.",
        color: "red",
      });
    }
  }

  async function returnDesignForChanges(workOrder) {
    const detail = jobDetails[workOrder.production_job_id];
    if (!detail?.order?.id) return;
    try {
      const note = `Customer changes requested by ${activeUser || "Administrator"} on ${new Date().toLocaleString()}.`;
      const { error } = await supabase
        .from("customer_orders")
        .update({
          status: "In Design",
          design_status: "In Design",
          design_notes: [detail.order.design_notes, note].filter(Boolean).join("\n"),
        })
        .eq("id", detail.order.id);
      if (error) throw error;
      await notifyTeam({
        names: [detail.order.order_owner || "Kory"],
        departments: ["Design"],
        title: "Artwork Changes Requested",
        message: `${detail.order.order_number || "Artwork order"} was returned for customer changes.`,
        sourceId: detail.order.id,
        targetPage: "designQueue",
        priority: "High",
      }).catch(console.warn);
      notifications.show({
        title: "Returned to Design",
        message: `The order is back in ${detail.order.order_owner || "Kory"}'s In Progress queue.`,
        color: "orange",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({ title: "Could Not Return Design", message: error.message, color: "red" });
    }
  }

  async function approveDesign(workOrder) {
    const detail = jobDetails[workOrder.production_job_id];
    if (!detail?.order?.id) return;
    try {
      const alreadyAtLaser = stationFor(workOrder) === "Laser";
      const result = alreadyAtLaser ? null : await completeProductionStep(
        workOrder.id,
        activeUser,
        "Customer approval confirmed and design released to the next station."
      );
      if (!result?.completed && result?.next_department) {
        await notifyTeam({
          departments: [result.next_department],
          title: `Work Released to ${result.next_department}`,
          message: `${workOrder.work_order_number} is ready to start.`,
          sourceId: workOrder.customer_order_id,
          targetPage: "productionControl",
        }).catch(console.warn);
      }
      const note = `Customer approval confirmed by ${activeUser || "Administrator"} on ${new Date().toLocaleString()}.`;
      const { error } = await supabase
        .from("customer_orders")
        .update({
          ...(alreadyAtLaser ? { status: "In Laser" } : {}),
          design_status: "Customer Approved",
          design_notes: [detail.order.design_notes, note].filter(Boolean).join("\n"),
        })
        .eq("id", detail.order.id);
      if (error) throw error;
      notifications.show({
        title: "Customer Approval Confirmed",
        message: `${result?.next_department || "Laser"} is now ready to begin.`,
        color: "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({ title: "Could Not Approve Design", message: error.message, color: "red" });
    }
  }

  async function completeWorkOrder(workOrder) {
    const completionNotes = window.prompt(
      "Enter a short completion note for the next station:"
    );
    if (!completionNotes?.trim()) return;
    try {
      const result = await completeProductionStep(
        workOrder.id,
        activeUser,
        completionNotes.trim()
      );
      if (!result?.completed && result?.next_department) {
        await notifyTeam({
          departments: [result.next_department],
          title: `Work Released to ${result.next_department}`,
          message: `${workOrder.work_order_number} is ready to start.`,
          sourceId: workOrder.customer_order_id,
          targetPage: "productionControl",
        }).catch(console.warn);
      }
      notifications.show({
        title: result?.completed ? "Production Route Completed" : "Step Completed",
        message: result?.completed
          ? "The order is ready for pickup, shipping, or installation."
          : `${result?.next_department || "The next station"} is now ready.`,
        color: "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Could Not Complete Work",
        message: error.message,
        color: "red",
      });
    }
  }

  async function returnToDesign(workOrder) {
    const reason = window.prompt("Why is this artwork being returned to Design?");
    if (!reason?.trim()) return;
    if (!window.confirm("Return this artwork to Design? It will be removed from the Laser Queue and reopened in the Design Queue.")) return;
    try {
      await returnLaserWorkToDesign(workOrder.id, activeUser, reason.trim());
      notifications.show({
        title: "Returned to Design",
        message: `${workOrder.work_order_number} was removed from Laser and reopened in the Design Queue.`,
        color: "orange",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Could Not Return Artwork",
        message: error?.message || "The artwork could not be returned to Design.",
        color: "red",
      });
    }
  }

  function workflowStage(workOrder) {
    const order = jobDetails[workOrder.production_job_id]?.order;
    if (order?.archived_at || order?.status === "Archived") return "Completed / Archive";
    if (order?.status === "Completed" || order?.fulfillment_completed) return "Completed / Archive";
    if (order?.status === "Ready for Pickup") return "Waiting for Pickup";
    if (["Ready to Ship", "Ready for Installation"].includes(order?.status)) return "Ready to Ship";
    if (order?.design_status === "Awaiting Customer Approval") return "Customer Approval";
    if (currentWorkflowStatus(workOrder) === "Needs Plaque") return "Needs Plaque";
    return stationFor(workOrder);
  }

  const displayedWorkOrders = useMemo(() => {
    if (!unifiedArtwork || stageFilter === "All Active Stages") {
      return workOrders.filter((workOrder) => workflowStage(workOrder) !== "Completed / Archive");
    }
    return workOrders.filter((workOrder) => workflowStage(workOrder) === stageFilter);
  }, [jobDetails, stageFilter, unifiedArtwork, workOrders]);

  const priorityQueueStation = PRIORITY_QUEUE_STATIONS.has(canonicalStation(department));
  const readyOrders = useMemo(() => {
    const ready = displayedWorkOrders.filter((workOrder) => workOrder.status === "Ready" && !["Customer Approval", "Waiting for Pickup", "Ready to Ship", "Completed / Archive"].includes(workflowStage(workOrder)));
    if (unifiedArtwork) return sortStationQueue(ready, jobDetails, true);
    return priorityQueueStation ? sortStationQueue(ready, jobDetails) : ready;
  }, [displayedWorkOrders, jobDetails, priorityQueueStation, unifiedArtwork]);

  const allAwaitingApprovalOrders = workOrders.filter((workOrder) => {
    const order = jobDetails[workOrder.production_job_id]?.order;
    return (department === "Design" || unifiedArtwork) && order?.design_status === "Awaiting Customer Approval";
  });
  const awaitingApprovalOrders = displayedWorkOrders.filter((workOrder) => {
    const order = jobDetails[workOrder.production_job_id]?.order;
    return (department === "Design" || unifiedArtwork) && order?.design_status === "Awaiting Customer Approval";
  });

  const inProgressOrders = displayedWorkOrders.filter((workOrder) => {
    const order = jobDetails[workOrder.production_job_id]?.order;
    return workOrder.status === "In Progress" && order?.design_status !== "Awaiting Customer Approval";
  });

  const blockedOrders = displayedWorkOrders.filter(
    (workOrder) => workOrder.status === "Blocked"
  );
  const needsPlaqueOrders = displayedWorkOrders.filter(
    (workOrder) => currentWorkflowStatus(workOrder) === "Needs Plaque"
  );

  const waitingPickupOrders = workOrders.filter((workOrder) => currentWorkflowStatus(workOrder) === "Waiting for Customer Pickup");
  const readyToShipOrders = workOrders.filter((workOrder) => currentWorkflowStatus(workOrder) === "Ready to Ship");
  const archivedOrders = workOrders.filter((workOrder) => workflowStage(workOrder) === "Completed / Archive");
  const activeArtworkOrders = workOrders.filter((workOrder) => workflowStage(workOrder) !== "Completed / Archive");
  const stageOverview = [
    ["All Active", activeArtworkOrders.length],
    ...SHOP_STATIONS.map((stage) => [
      stage,
      workOrders.filter((workOrder) => workflowStage(workOrder) === stage).length,
    ]),
    ["Needs Plaque", workOrders.filter((workOrder) => workflowStage(workOrder) === "Needs Plaque").length],
    ["Customer Approval", allAwaitingApprovalOrders.length],
    ["Waiting for Pickup", waitingPickupOrders.length],
    ["Ready to Ship", readyToShipOrders.length],
    ["Completed / Archive", archivedOrders.length],
  ];

  function selectStageOverview(stage) {
    if (stage === "All Active") {
      setStageFilter("All Active Stages");
      setQueueFilter("All");
      return;
    }
    setStageFilter(stage);
    setQueueFilter(stage === "Completed / Archive" ? "Completed / Archive" : "All");
  }

  function toggleWorkOrderSelection(workOrderId) {
    setSelectedWorkOrderIds((current) => current.includes(workOrderId)
      ? current.filter((id) => id !== workOrderId)
      : [...current, workOrderId]);
  }

  function selectedPriorityOrders() {
    return workOrders
      .filter((workOrder) => selectedWorkOrderIds.includes(workOrder.id) && workOrder.production_job_id)
      .filter((workOrder, index, list) =>
        list.findIndex((item) => item.production_job_id === workOrder.production_job_id) === index
      );
  }

  function priorityItemLabel(workOrder) {
    const detail = jobDetails[workOrder.production_job_id] || {};
    const customerName = detail.order?.artwork_customer_name || getCustomerName(detail.customer);
    const itemName = (detail.items || [])
      .map((item) => item.item_name || item.description)
      .filter(Boolean)
      .join(", ");
    return `${customerName} — ${itemName || detail.job?.production_job_number || workOrder.work_order_number || "Artwork item"}`;
  }

  function priorityChecklistFor(workOrder) {
    return priorityChecklistByJob[String(workOrder.production_job_id)] || {};
  }

  function cardDueDateFor(workOrder) {
    const detail = jobDetails[workOrder.production_job_id] || {};
    const value = detail.job?.due_date || detail.project?.due_date || detail.order?.due_date || "";
    return value ? String(value).slice(0, 10) : "";
  }

  function priorityDueDateFor(workOrder) {
    const checklist = priorityChecklistFor(workOrder);
    return checklist.due_date !== undefined ? checklist.due_date : cardDueDateFor(workOrder);
  }

  async function openHotPriorityModal() {
    const selectedOrders = selectedPriorityOrders();
    if (!selectedOrders.length) return;
    const jobIds = selectedOrders.map((workOrder) => workOrder.production_job_id);
    const { data, error } = await supabase
      .from("artwork_priority_items")
      .select("production_job_id,needs_cut,needs_paint,needs_powder_coat,needs_prep,needs_touch_up,needs_patina,needs_welding,needs_clear_coat,other_requirements,notes,due_date")
      .in("production_job_id", jobIds);
    if (error) {
      notifications.show({ title: "Priority Details Could Not Load", message: error.message, color: "red" });
      return;
    }
    setPriorityChecklistByJob(Object.fromEntries((data || []).map((row) => [
      String(row.production_job_id),
      {
        needs_cut: Boolean(row.needs_cut),
        needs_paint: Boolean(row.needs_paint),
        needs_powder_coat: Boolean(row.needs_powder_coat),
        needs_prep: Boolean(row.needs_prep),
        needs_touch_up: Boolean(row.needs_touch_up),
        needs_patina: Boolean(row.needs_patina),
        needs_welding: Boolean(row.needs_welding),
        needs_clear_coat: Boolean(row.needs_clear_coat),
        other_requirements: row.other_requirements || "",
        notes: row.notes || "",
        due_date: row.due_date || cardDueDateFor(selectedOrders.find((workOrder) => String(workOrder.production_job_id) === String(row.production_job_id)) || {}),
      },
    ])));
    setPriorityModalOpen(true);
  }

  function updatePriorityChecklist(workOrder, field, value) {
    const key = String(workOrder.production_job_id);
    setPriorityChecklistByJob((current) => ({
      ...current,
      [key]: { ...(current[key] || {}), [field]: value },
    }));
  }

  async function addSelectedToHotPriority() {
    if (prioritySaving || selectedWorkOrderIds.length === 0) return;
    const selectedOrders = selectedPriorityOrders();

    if (selectedOrders.length === 0) {
      notifications.show({ title: "No Artwork Selected", message: "Select at least one artwork item first.", color: "orange" });
      return;
    }

    setPrioritySaving(true);
    try {
      const profile = await getProfileByName("Chris");
      if (!profile) throw new Error("The legacy priority owner profile could not be found.");
      const { data: userData, error: userError } = await supabase.auth.getUser();
      if (userError) throw userError;

      const now = new Date().toISOString();
      const payload = selectedOrders.map((workOrder) => {
        const checklist = priorityChecklistFor(workOrder);
        return {
          production_job_id: workOrder.production_job_id,
          employee_profile_id: profile.id,
          needs_cut: Boolean(checklist.needs_cut),
          needs_paint: Boolean(checklist.needs_paint),
          needs_powder_coat: Boolean(checklist.needs_powder_coat),
          needs_prep: Boolean(checklist.needs_prep),
          needs_touch_up: Boolean(checklist.needs_touch_up),
          needs_patina: Boolean(checklist.needs_patina),
          needs_welding: Boolean(checklist.needs_welding),
          needs_clear_coat: Boolean(checklist.needs_clear_coat),
          due_date: checklist.due_date !== undefined ? (checklist.due_date || null) : (cardDueDateFor(workOrder) || null),
          other_requirements: String(checklist.other_requirements || "").trim() || null,
          notes: String(checklist.notes || "").trim() || null,
          status: "Open",
          created_by: userData?.user?.id || null,
          completed_at: null,
          completed_by: null,
          updated_at: now,
        };
      });
      const { error: listError } = await supabase
        .from("artwork_priority_items")
        .upsert(payload, { onConflict: "production_job_id,employee_profile_id" });
      if (listError) throw listError;

      const { error: priorityError } = await supabase
        .from("work_orders")
        .update({ priority: "High", updated_at: now })
        .in("id", selectedOrders.map((workOrder) => workOrder.id));
      if (priorityError) throw priorityError;

      setSelectedWorkOrderIds([]);
      setPriorityModalOpen(false);
      setPriorityChecklistByJob({});
      notifications.show({
        title: "Added to Hot Priority",
        message: `${selectedOrders.length} item${selectedOrders.length === 1 ? " is" : "s are"} now on the shared Hot Priority list.`,
        color: "green",
      });
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Priority Items Could Not Be Saved",
        message: error?.message || "Please refresh and try again.",
        color: "red",
      });
    } finally {
      setPrioritySaving(false);
    }
  }

  function visibleSelectableOrders() {
    if (queueFilter === "Ready") return readyOrders;
    if (queueFilter === "In Progress") return inProgressOrders;
    if (queueFilter === "Blocked") return blockedOrders;
    if (queueFilter === "Customer Approval") return awaitingApprovalOrders;
    if (queueFilter === "Waiting for Pickup") return waitingPickupOrders;
    if (queueFilter === "Ready to Ship") return readyToShipOrders;
    return displayedWorkOrders.filter((workOrder) => workflowStage(workOrder) !== "Completed / Archive");
  }

  async function moveSelectedArtwork() {
    if (!bulkStage || bulkMoving || selectedWorkOrderIds.length === 0) return;
    const selectedOrders = workOrders.filter((workOrder) =>
      selectedWorkOrderIds.includes(workOrder.id) &&
      workflowStage(workOrder) !== "Completed / Archive" &&
      stationFor(workOrder) !== bulkStage
    );
    if (selectedOrders.length === 0) {
      notifications.show({
        title: "Nothing to Move",
        message: "The selected artwork is already in that stage or is archived.",
        color: "orange",
      });
      return;
    }

    setBulkMoving(true);
    const results = await Promise.allSettled(selectedOrders.map((workOrder) =>
      moveArtworkToStation(
        workOrder.id,
        bulkStage,
        activeUser,
        `Bulk moved from ${stationFor(workOrder)} to ${bulkStage} from the Artwork Workflow.`
      )
    ));
    const failed = results.filter((result) => result.status === "rejected");
    const movedCount = results.length - failed.length;
    notifications.show({
      title: failed.length ? "Bulk Move Partially Completed" : "Artwork Moved",
      message: failed.length
        ? `${movedCount} moved to ${bulkStage}; ${failed.length} could not be moved.`
        : `${movedCount} artwork job${movedCount === 1 ? " was" : "s were"} moved to ${bulkStage}.`,
      color: failed.length ? "orange" : "green",
    });
    setSelectedWorkOrderIds([]);
    setBulkStage(null);
    setStageFilter(bulkStage);
    setQueueFilter("All");
    await loadQueue();
    setBulkMoving(false);
  }

  const isAdministrator = String(accessLevel || "").toLowerCase().includes("admin");
  const pendingArtworkUpdates = unifiedArtwork
    ? workOrders.filter(artworkDraftChanged)
    : [];


  function printArtworkJobSheet(workOrder) {
    const detail = jobDetails[workOrder.production_job_id];
    if (!detail) {
      notifications.show({ title: "Job Details Not Ready", message: "Refresh the queue and try again.", color: "orange" });
      return;
    }
    const printWindow = window.open("", "_blank", "width=1050,height=800");
    if (!printWindow) {
      notifications.show({ title: "Print Window Blocked", message: "Allow pop-ups for Metal Worx OS and try again.", color: "red" });
      return;
    }

    const job = detail.job || {};
    const order = detail.order || {};
    const customer = detail.customer;
    const project = detail.project;
    const items = detail.items || [];
    const images = detail.images || [];
    const customerName = order.artwork_customer_name || project?.contact_name || getCustomerName(customer);
    const itemName = order.title || project?.project_name || getProductNames(items, detail.products || []);
    const designNotes = String(order.design_notes || "");
    const designLines = designNotes.split("\n").map((line) => line.trim()).filter(Boolean);
    const designSource = designLines[0] || "Not specified";
    const designFile = designLines.find((line) => line.toLowerCase().startsWith("design file:"));
    const dateOrdered = String(order.notes || "").match(/Date ordered:\s*([^\n]*)/i)?.[1] || "Not recorded";
    const instructionsFromOrder = String(order.notes || "").match(/Special instructions:\s*([\s\S]*)$/i)?.[1];
    const descriptions = items.map((item) => item.description).filter(Boolean);
    const descriptionsText = descriptions.join("\n\n") ||
      designLines.slice(1).filter((line) => !line.toLowerCase().startsWith("design file:")).join("\n");
    const itemNoteDetails = items.map((item) => parseArtworkItemNotes(item.notes));
    const instructions = itemNoteDetails.map((notes) => notes.specialInstructions).filter(Boolean).join("\n\n") || instructionsFromOrder || "None";
    const quantity = items.reduce((total, item) => total + Math.max(1, Math.floor(Number(item.quantity) || 1)), 0) || 1;
    const totalPrice = Number(order.total_amount || 0);
    const fields = [
      ["Customer", customerName],
      ["Phone", customer?.phone || order.artwork_customer_phone || "Not provided"],
      ["Email", customer?.email || order.artwork_customer_email || "Not provided"],
      ["Date Ordered", dateOrdered],
      ["Due Date", formatPrintDate(job.due_date || order.due_date || project?.due_date)],
      ["Assigned To", workOrder.assigned_to || order.order_owner || "Unassigned"],
      ["Stage", stationFor(workOrder)],
      ["Status", workOrder.status || "Ready"],
      ["Quantity", quantity],
      ["Order Total", totalPrice.toLocaleString("en-US", { style: "currency", currency: "USD" })],
      ["Artwork Source", designSource],
      ["Design Fee", order.design_fee_required
        ? (order.design_fee_paid || order.design_fee_status === "Paid" ? "Paid" : "Pending")
        : "Not required"],
      ["Rush", job.rush || order.rush || workOrder.priority === "High" || workOrder.priority === "Rush" ? "YES" : "NO"],
      ["Needs Plaque", job.plaque_required ? "YES" : "NO"],
    ].map(([label, value]) =>
      "<div class='field'><div class='label'>" + escapePrintHtml(label) +
      "</div><div class='value'>" + escapePrintHtml(value || "Not provided") + "</div></div>"
    ).join("");
    const itemRows = items.length
      ? items.map((item, index) => {
          const itemNotes = itemNoteDetails[index] || parseArtworkItemNotes(item.notes);
          return "<article class='project'><div class='project-heading'><strong>" +
            escapePrintHtml(item.item_name || item.design_name || itemName) +
            "</strong><span>Qty " + escapePrintHtml(item.quantity || 1) +
            " · Unit " + escapePrintHtml(Number(item.unit_price || 0).toLocaleString("en-US", { style: "currency", currency: "USD" })) +
            "</span></div><div class='description'><b>Project Description</b><br>" +
            escapePrintHtml(item.description || "No description entered.") +
            "</div><div class='instructions'><b>Special Instructions</b><br>" +
            escapePrintHtml(itemNotes.specialInstructions || instructionsFromOrder || "None") + "</div>" +
            (itemNotes.plaqueWriteup
              ? "<div class='instructions'><b>Plaque Write-Up</b><br>" + escapePrintHtml(itemNotes.plaqueWriteup) + "</div>"
              : "") + "</article>";
        }).join("")
      : "<article class='project'><div class='description'><b>Project Description</b><br>" +
        escapePrintHtml(descriptionsText || "No description entered.") +
        "</div><div class='instructions'><b>Special Instructions</b><br>" +
        escapePrintHtml(instructions) + "</div></article>";
    const imageCards = images.length
      ? images.map((image) =>
          "<figure><img src='" + escapePrintHtml(image.image_url) + "' alt='" +
          escapePrintHtml(image.caption || image.image_type || "Reference image") + "'><figcaption>" +
          escapePrintHtml(image.caption || image.image_type || "Reference image") + "</figcaption></figure>"
        ).join("")
      : "<p class='empty'>No reference images attached.</p>";
    const logoUrl = window.location.origin + "/metal_worx_header_logo_transparent(1).png";
    const html = [
      "<!doctype html><html><head><meta charset='utf-8'><title>Artwork Job Sheet - ",
      escapePrintHtml(order.order_number || workOrder.work_order_number || "Artwork Job"),
      "</title><style>*{box-sizing:border-box}body{margin:0;color:#171717;background:#fff;font:11px/1.4 Arial,Helvetica,sans-serif}",
      ".sheet{max-width:980px;margin:0 auto;padding:24px}.header{display:grid;grid-template-columns:145px 1fr auto;gap:18px;align-items:center;border-bottom:4px solid #c90018;padding-bottom:14px}.logo{width:140px;max-height:68px;object-fit:contain}",
      "h1{font-size:23px;margin:3px 0}.eyebrow{font-weight:800;color:#c90018;letter-spacing:.12em;text-transform:uppercase}.number{text-align:right}.number strong{font-size:16px;display:block}",
      ".grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:9px;margin-top:13px}.field,.project{border:1px solid #bbb;border-radius:6px;padding:8px;break-inside:avoid}.label{font-size:8px;font-weight:800;color:#666;text-transform:uppercase;letter-spacing:.07em}.value{font-size:11px;font-weight:700;margin-top:3px;overflow-wrap:anywhere}",
      "section{margin-top:16px;break-inside:avoid}h2{font-size:14px;text-transform:uppercase;margin:0 0 8px;border-bottom:2px solid #c90018;padding-bottom:4px}.project{margin-bottom:9px}.project-heading{display:flex;justify-content:space-between;gap:10px;font-size:13px}.description,.instructions{margin-top:8px;white-space:pre-wrap;overflow-wrap:anywhere}.instructions{padding:7px;background:#f4f4f4;border-left:3px solid #c90018}",
      ".file{padding:8px;border:1px dashed #999;border-radius:5px}.images{display:grid;grid-template-columns:repeat(3,1fr);gap:9px}figure{margin:0;border:1px solid #ccc;border-radius:5px;padding:6px;break-inside:avoid}figure img{display:block;width:100%;height:145px;object-fit:contain}figcaption{text-align:center;color:#555;font-size:9px;margin-top:4px}.empty{color:#666;font-style:italic}",
      "footer{margin-top:18px;padding-top:7px;border-top:1px solid #aaa;display:flex;justify-content:space-between;color:#666;font-size:8px}@page{size:letter;margin:.4in}@media print{.sheet{max-width:none;padding:0}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style></head><body>",
      "<main class='sheet'><header class='header'><img class='logo' src='", escapePrintHtml(logoUrl),
      "' alt='Metal Worx'><div><div class='eyebrow'>Artwork Job Sheet</div><h1>",
      escapePrintHtml(itemName), "</h1><div>", escapePrintHtml(customerName), "</div></div><div class='number'><span class='label'>Order Number</span><strong>",
      escapePrintHtml(order.order_number || workOrder.work_order_number || "Not assigned"), "</strong><span>",
      escapePrintHtml(job.production_job_number || workOrder.work_order_number || "No job number"),
      "</span></div></header><div class='grid'>", fields, "</div>",
      "<section><h2>Project Details</h2>", itemRows, "</section>",
      "<section><h2>Design File / Search Name</h2><div class='file'>",
      escapePrintHtml(designFile ? designFile.slice(designFile.indexOf(":") + 1).trim() : "Not specified"),
      "</div></section><section><h2>Reference Images</h2><div class='images'>", imageCards, "</div></section>",
      "<footer><span>Metal Worx OS · Artwork Job Sheet</span><span>Printed ", escapePrintHtml(new Date().toLocaleString()), "</span></footer></main>",
      "<script>window.addEventListener('load',function(){window.setTimeout(function(){window.print()},700)})</script></body></html>"
    ].join("");

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
  }

  async function deleteArtworkJob() {
    if (!deleteTarget || !deleteReason.trim() || deletingJob) return;
    const order = jobDetails[deleteTarget.production_job_id]?.order;
    if (!order?.id) {
      notifications.show({ title: "Job Could Not Be Deleted", message: "This artwork job is not linked to a customer order.", color: "red" });
      return;
    }
    setDeletingJob(true);
    try {
      const { error } = await supabase.from("customer_orders").update({
        archive_previous_status: order.status || "New",
        status: "Archived",
        archived_at: new Date().toISOString(),
        archived_by: activeUser || "Administrator",
        archive_reason: deleteReason.trim(),
      }).eq("id", order.id);
      if (error) throw error;
      notifications.show({
        title: "Job Removed From Active Workflow",
        message: "The job is now in Archived Orders, where it can be restored if needed.",
        color: "green",
      });
      setDeleteTarget(null);
      setDeleteReason("");
      setDetailTarget(null);
      await loadQueue();
    } catch (error) {
      notifications.show({
        title: "Job Could Not Be Deleted",
        message: error?.message || "The job was not removed from the active workflow.",
        color: "red",
      });
    } finally {
      setDeletingJob(false);
    }
  }

  function renderWorkOrder(workOrder) {
    const detail = jobDetails[workOrder.production_job_id];
    const job = detail?.job;
    const customer = detail?.customer;
    const order = detail?.order;
    const designWork = (department === "Design" || unifiedArtwork) ? getDesignWorkDetails(order) : { workType: "", fileName: "" };
    const items = detail?.items || [];
    const products = detail?.products || [];
    const project = detail?.project;
    const images = detail?.images || [];
    const materials = detail?.materials || [];
    const customerName = order?.artwork_customer_name || project?.contact_name || getCustomerName(customer);
    const companyName = getCustomerCompany(customer);
    const productNames = getProductNames(items, products);
    const totalQuantity = items.reduce((total, item) => total + Math.max(1, Math.floor(Number(item.quantity) || 1)), 0);
    const orderNumber =
      order?.order_number ||
      order?.customer_order_number ||
      project?.project_number ||
      "Order not linked";
    const priority = job?.rush ? "Rush" : workOrder.priority || "Normal";
    const overdue = isPastDue(job?.due_date);
    const materialBlockers = materials.filter(
      (request) =>
        request.blocked_work ||
        Number(request.shortage_count || 0) > 0 ||
        !["Fulfilled", "Received", "Completed", "Cancelled"].includes(request.status)
    );
    const materialsReady = materials.length === 0 || materialBlockers.length === 0;
    const orderNoteLines = String(order?.notes || "").split("\n").map((line) => line.trim()).filter(Boolean);
    const specialInstructionLine = orderNoteLines.findIndex((line) => /^special instructions?:/i.test(line));
    const itemNoteDetails = items.map((item) => parseArtworkItemNotes(item.notes));
    const specialInstructionText = [...new Set([
      specialInstructionLine >= 0
        ? orderNoteLines.slice(specialInstructionLine).join("\n").replace(/^special instructions?:\s*/i, "")
        : "",
      ...itemNoteDetails.map((notes) => notes.specialInstructions),
    ].filter(Boolean))].join("\n");
    const plaqueWriteupText = [...new Set(itemNoteDetails.map((notes) => notes.plaqueWriteup).filter(Boolean))].join("\n");
    const projectDescription = [
      designWork.description,
      ...items.map((item) => item.description).filter(Boolean),
    ].map((value) => String(value || "").trim()).filter(Boolean)[0] || "";
    const projectNoteLines = [
      ...(specialInstructionLine >= 0 ? orderNoteLines.slice(0, specialInstructionLine) : orderNoteLines),
      job?.notes,
      project?.internal_notes,
      workOrder.notes,
    ].flatMap((value) => String(value || "").split("\n").map((line) => line.trim()).filter(Boolean));
    const uniqueProjectNotes = [...new Set(projectNoteLines)];

    return (
      <Card key={workOrder.id} withBorder radius="lg" p="md">
        <Stack gap="xs">
          <Group justify="space-between" align="flex-start" wrap="wrap">
            <Group gap="xs">
              <Badge color={getStatusColor(workOrder.status)} variant="light">
                {workOrder.status}
              </Badge>
              {priority !== "Normal" && (
                <Badge color={priority === "Rush" ? "red" : "orange"} variant="filled">
                  {priority}
                </Badge>
              )}
              {overdue && <Badge color="red" variant="outline">Overdue</Badge>}
              {unifiedArtwork && (
                <Badge color={job?.plaque_required ? "orange" : "gray"} variant="light">
                  {job?.plaque_required ? "Needs Plaque" : "No Plaque"}
                </Badge>
              )}
              {unifiedArtwork && (
                <Badge color="blue" variant="light">
                  Qty {totalQuantity}
                </Badge>
              )}
              {isDesignStation(workOrder) && (
                <Badge
                  color={order?.design_fee_required
                    ? (order?.design_fee_paid || order?.design_fee_status === "Paid" ? "green" : "orange")
                    : "gray"}
                  variant="light"
                >
                  {order?.design_fee_required
                    ? (order?.design_fee_paid || order?.design_fee_status === "Paid" ? "$50 Fee Paid" : "$50 Fee Pending")
                    : "No Design Fee"}
                </Badge>
              )}
            </Group>

            <Text size="xs" c="dimmed">{getStationAge(workOrder)}</Text>
          </Group>

          <Title order={4} style={{ lineHeight: 1.2, overflowWrap: "anywhere" }}>
            {customerName} — {order?.title || project?.project_name || productNames}
          </Title>

          {(projectDescription || specialInstructionText || uniqueProjectNotes.length > 0) && (
            <Paper withBorder radius="md" p="sm" bg="dark.6">
              <Stack gap="sm">
                {projectDescription && (
                  <div>
                    <Text size="sm" fw={800}>Project Description</Text>
                    <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap" }}>{projectDescription}</Text>
                    {order?.design_updated_at && <Text size="xs" c="dimmed" mt={5}>Design details last updated {new Date(order.design_updated_at).toLocaleString()}{order.design_updated_by ? ` by ${order.design_updated_by}` : ""}</Text>}
                  </div>
                )}
                {specialInstructionText && (
                  <div>
                    <Text size="sm" fw={800}>Special Instructions</Text>
                    <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap" }}>{specialInstructionText}</Text>
                  </div>
                )}
                {uniqueProjectNotes.length > 0 && (
                  <div>
                    <Text size="sm" fw={800}>Project Notes</Text>
                    <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap" }}>{uniqueProjectNotes.join("\n")}</Text>
                  </div>
                )}
                {plaqueWriteupText && (
                  <div>
                    <Text size="sm" fw={800}>Plaque Write-Up</Text>
                    <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap" }}>{plaqueWriteupText}</Text>
                  </div>
                )}
              </Stack>
            </Paper>
          )}

          {unifiedArtwork && (
            <Paper withBorder radius="md" p="sm">
              <Stack gap="sm">
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                  <Select
                    label="Stage"
                    description="Choose where the job belongs"
                    data={SHOP_STATIONS}
                    value={artworkDraft(workOrder).stage}
                    allowDeselect={false}
                    disabled={!isAdministrator || Boolean(movingStageId) || workflowStage(workOrder) === "Completed / Archive"}
                    onChange={(value) => updateArtworkDraft(workOrder, "stage", value)}
                  />
                  <Select
                    label="Status"
                    description="Choose its current work or delivery status"
                    data={artworkStatusOptions({ ...workOrder, department: artworkDraft(workOrder).stage })}
                    value={artworkDraft(workOrder).status}
                    allowDeselect={false}
                    disabled={!isAdministrator || savingAction}
                    onChange={(value) => updateArtworkDraft(workOrder, "status", value)}
                  />
                </SimpleGrid>
                <Checkbox
                  label="This job needs a plaque"
                  checked={artworkDraft(workOrder).plaqueRequired}
                  disabled={!isAdministrator || savingAction}
                  onChange={(event) => {
                    const nextValue = event.currentTarget.checked;
                    if (!confirmPlaqueUncheck(artworkDraft(workOrder).plaqueRequired, nextValue)) return;
                    updateArtworkDraft(workOrder, "plaqueRequired", nextValue);
                  }}
                />
                {moneyPrivacy.unlocked ? (
                  <NumberInput
                    label="Final Sale Price"
                    description="Saved permanently with this order for future lookup and reports"
                    prefix="$"
                    decimalScale={2}
                    fixedDecimalScale
                    min={0}
                    value={artworkDraft(workOrder).salePrice}
                    disabled={!isAdministrator || savingAction}
                    onChange={(value) => updateArtworkDraft(workOrder, "salePrice", Number(value || 0))}
                  />
                ) : (
                  <Text size="sm" c="dimmed">Final Sale Price: $••••••</Text>
                )}
                {isAdministrator && (workflowStage(workOrder) !== "Completed / Archive" || artworkDraftChanged(workOrder)) && (
                  <Button
                    color="red"
                    loading={savingAction || movingStageId === workOrder.id}
                    disabled={!artworkDraftChanged(workOrder)}
                    onClick={() => saveArtworkUpdate(workOrder)}
                  >
                    {workflowStage(workOrder) === "Completed / Archive" ? "Save Final Sale Price" : "Update Stage, Status & Price"}
                  </Button>
                )}
              </Stack>
            </Paper>
          )}

          <Stack gap={2}>
            {companyName && <Text fw={700}>{companyName}</Text>}
            {(department === "Design" || unifiedArtwork) && order?.design_notes && (
              <Text size="sm" c={`${designWork.color}.4`} fw={800}>
                Artwork: {String(order.design_notes).split("\n")[0]}
              </Text>
            )}
            {(department === "Design" || unifiedArtwork) && designWork.fileName && (
              <Text size="sm"><b>Find File:</b> {designWork.fileName}</Text>
            )}
            {(department === "Design" || unifiedArtwork) && (order?.artwork_customer_phone || order?.artwork_customer_email) && (
              <Text size="sm" c="dimmed">
                {[order.artwork_customer_phone, order.artwork_customer_email].filter(Boolean).join(" • ")}
              </Text>
            )}
            <Text size="sm" c="dimmed">
              {orderNumber}
              {job?.production_job_number
                ? ` • ${job.production_job_number}`
                : ""}
              {workOrder.work_order_number
                ? ` • ${workOrder.work_order_number}`
                : ""}
            </Text>
          </Stack>

          <Card withBorder radius="md" p="xs">
            <SimpleGrid cols={2} spacing={6}>
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">Due Date</Text>

              <Text size="sm" fw={700}>
                {formatDate(job?.due_date)}
              </Text>
            </Group>
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">Job Progress</Text>

              <Text size="sm" fw={700}>
                {job?.progress_percent || 0}%
              </Text>
            </Group>
            <Group justify="space-between" wrap="nowrap">
              <Group gap={6}>
                <IconUserCheck size={15} />
                <Text size="sm">Assigned To</Text>
              </Group>
              <Text size="sm" fw={700}>{workOrder.assigned_to || "Unassigned"}</Text>
            </Group>
            <Group justify="space-between" wrap="nowrap">
              <Group gap={6}>
                <IconClock size={15} />
                <Text size="sm">Station Time</Text>
              </Group>
              <Text size="sm" fw={700}>{getStationAge(workOrder)}</Text>
            </Group>
            </SimpleGrid>

            <Progress
              mt="xs"
              value={job?.progress_percent || 0}
              color="red"
              size="sm"
              radius="xl"
            />
          </Card>

          <SimpleGrid cols={2} spacing="xs">
            <Paper withBorder radius="md" p="xs">
              <Text size="xs" fw={900} c="dimmed">MATERIALS</Text>
              <Stack gap={3} mt={4}>
                <Text size="xs" fw={700}>
                  {materials.length ? `${materials.length} request${materials.length === 1 ? "" : "s"}` : "No request required"}
                </Text>
                <Badge size="sm" w="fit-content" color={materialsReady ? "green" : "orange"} variant="light">
                  {materialsReady ? "Ready" : `${materialBlockers.length} need attention`}
                </Badge>
              </Stack>
            </Paper>
            <Paper withBorder radius="md" p="xs">
              <Text size="xs" fw={900} c="dimmed">ARTWORK / FILES</Text>
              <Stack gap={3} mt={4}>
                <Text size="xs" fw={700}>{images.length} attached</Text>
                <Badge size="sm" w="fit-content" color={images.length ? "blue" : "gray"} variant="light">
                  {images.length ? "Available" : "None"}
                </Badge>
              </Stack>
            </Paper>
          </SimpleGrid>

          <div>
            <Group gap="xs" mb="xs">
              <IconPhoto size={16} />
              <Text size="sm" fw={800}>Artwork & Reference Images ({images.length})</Text>
            </Group>
            <DesignImageGallery
              images={images}
              imageHeight={120}
              emptyMessage="No artwork or reference images are attached yet. Use Edit File / Design Info to add them."
              onDelete={isAdministrator ? removeOrderImage : undefined}
              deletingImageId={deletingImageId}
            />
          </div>

          <FileButton
            multiple
            accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
            onChange={(files) => uploadFinishedPhotosFromCard(workOrder, files)}
          >
            {(props) => (
              <Button
                {...props}
                fullWidth
                color="green"
                variant="light"
                leftSection={<IconPhoto size={16} />}
                loading={uploadingFinishedWorkOrderId === workOrder.id}
              >
                Upload Finished Product Photos
              </Button>
            )}
          </FileButton>

          {workOrder.status === "Blocked" && (
            <Alert icon={<IconAlertTriangle size={18} />} color="red" title="Work is blocked">
              {workOrder.blocked_reason || "No blocker reason was recorded."}
            </Alert>
          )}

          <SimpleGrid cols={2} spacing="xs">
            {(isDesignStation(workOrder) || unifiedArtwork) && (
              <Button
                fullWidth
                size="xs"
                color="blue"
                variant="light"
                leftSection={<IconEdit size={15} />}
                onClick={() => openDesignEditor(workOrder)}
              >
                Edit File / Design Info
              </Button>
            )}
            {unifiedArtwork && (
              <Button
                fullWidth
                size="xs"
                color="red"
                variant="light"
                leftSection={<IconPrinter size={15} />}
                onClick={() => printArtworkJobSheet(workOrder)}
              >
                Print Artwork Sheet
              </Button>
            )}
            {unifiedArtwork && isAdministrator && order?.id && !order.archived_at && (
              <Button
                fullWidth
                size="xs"
                color="red"
                variant="subtle"
                leftSection={<IconTrash size={15} />}
                onClick={() => {
                  setDeleteTarget(workOrder);
                  setDeleteReason("");
                }}
              >
                Delete Job
              </Button>
            )}
            <Button fullWidth size="xs" variant="subtle" color="gray" leftSection={<IconHistory size={15} />} onClick={() => openHistory(workOrder)}>
              History
            </Button>
            {!workOrder.assigned_to && (
              <Button fullWidth size="xs" variant="light" leftSection={<IconUserCheck size={15} />} onClick={() => claimWorkOrder(workOrder)}>
                Claim
              </Button>
            )}
            {isAdministrator && (
              <Button fullWidth size="xs" variant="subtle" color="orange" leftSection={<IconFlag size={15} />} onClick={() => togglePriority(workOrder)}>
                {workOrder.priority === "High" ? "Normal Priority" : "Mark High Priority"}
              </Button>
            )}
            {isAdministrator && stationFor(workOrder) === "Laser" && (
              <Button fullWidth size="xs" variant="light" color="orange" leftSection={<IconRoute size={15} />} onClick={() => returnToDesign(workOrder)}>
                Return to Design
              </Button>
            )}
            <Button
              fullWidth size="xs"
              variant="subtle"
              color="gray"
              leftSection={<IconNotes size={15} />}
              onClick={() => {
                setNoteTarget(workOrder);
                setNoteText("");
              }}
            >
              Add Note
            </Button>
            {isAdministrator && (
              <Button
                fullWidth size="xs"
                variant="subtle"
                color="orange"
                leftSection={<IconRoute size={15} />}
                onClick={() => {
                  setBypassTarget(workOrder);
                  setBypassReason("");
                }}
              >
                Admin Bypass
              </Button>
            )}
            {workOrder.status === "Blocked" ? (
              <Button fullWidth size="xs" color="green" variant="light" onClick={() => resumeWorkOrder(workOrder)}>Resume Work</Button>
            ) : (
              <Button fullWidth size="xs" color="red" variant="subtle" onClick={() => blockWorkOrder(workOrder)}>Mark Blocked</Button>
            )}
          </SimpleGrid>

          <Group grow wrap="wrap">
            <Button
              variant="light"
              color="gray"
              onClick={() => openProductionJob(workOrder)}
            >
              Open Job
            </Button>

            {(isDesignStation(workOrder) || stationFor(workOrder) === "Laser") && order?.design_status === "Awaiting Customer Approval" ? (
              isAdministrator ? (
                <>
                  <Button color="orange" variant="light" onClick={() => returnDesignForChanges(workOrder)}>Changes Requested</Button>
                  <Button color="green" onClick={() => approveDesign(workOrder)}>Confirm Approval</Button>
                </>
              ) : (
                <Button disabled>Waiting for Administrator</Button>
              )
            ) : (
              <>
                <Button color="red" variant="light" disabled={workOrder.status !== "Ready"} onClick={() => startWorkOrder(workOrder)}>Start</Button>
                {isDesignStation(workOrder) ? (
                  <>
                    <Button
                      color="green"
                      h="auto"
                      mih={42}
                      py={8}
                      styles={{ label: { whiteSpace: "normal", lineHeight: 1.15, textAlign: "center" } }}
                      disabled={workOrder.status !== "In Progress"}
                      onClick={() => approveDesign(workOrder)}
                    >
                      Completed — Ready to Cut
                    </Button>
                    <FileButton onChange={(file) => submitDesignForApproval(workOrder, file)} accept="image/*,.pdf,.svg">
                      {(props) => <Button {...props} color="blue" variant="light" disabled={workOrder.status !== "In Progress"}>Upload Proof for Approval</Button>}
                    </FileButton>
                  </>
                ) : (
                  <Button color="green" disabled={workOrder.status !== "In Progress"} onClick={() => completeWorkOrder(workOrder)}>Complete</Button>
                )}
              </>
            )}
          </Group>
        </Stack>
      </Card>
    );
  }

  function renderQueueCard(workOrder, showQueuePosition = false) {
    const detail = jobDetails[workOrder.production_job_id];
    const job = detail?.job;
    const customer = detail?.customer;
    const project = detail?.project;
    const order = detail?.order;
    const designWork = (department === "Design" || unifiedArtwork) ? getDesignWorkDetails(order) : { workType: "", fileName: "" };
    const customerName = order?.artwork_customer_name || project?.contact_name || getCustomerName(customer);
    const workName = order?.title || project?.project_name || getProductNames(detail?.items || [], detail?.products || []);
    const overdue = isPastDue(job?.due_date);
    const workOrderStation = canonicalStation(workOrder.department) || workOrder.department;
    const stationReadyOrders = showQueuePosition && PRIORITY_QUEUE_STATIONS.has(workOrderStation)
      ? readyOrders.filter((candidate) => (canonicalStation(candidate.department) || candidate.department) === workOrderStation)
      : [];
    const stationQueueIndex = stationReadyOrders.findIndex((candidate) => candidate.id === workOrder.id);
    const queuePosition = stationQueueIndex >= 0 ? stationQueueIndex + 1 : null;
    const queueReason = getStationQueueReason(workOrder, detail);

    return (
      <Card
        key={workOrder.id}
        withBorder
        radius="lg"
        p="md"
        role="button"
        tabIndex={0}
        onClick={() => setDetailTarget(workOrder)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") setDetailTarget(workOrder);
        }}
        style={{ cursor: "pointer" }}
      >
        <Stack gap="sm">
          <Group justify="space-between" align="flex-start" wrap="nowrap">
            <Group gap={6} wrap="wrap">
              {unifiedArtwork && isAdministrator && workflowStage(workOrder) !== "Completed / Archive" && (
                <Checkbox
                  aria-label={`Select ${workOrder.work_order_number || "artwork"}`}
                  checked={selectedWorkOrderIds.includes(workOrder.id)}
                  onClick={(event) => event.stopPropagation()}
                  onChange={() => toggleWorkOrderSelection(workOrder.id)}
                />
              )}
              {queuePosition && (
                <Badge color={queuePosition === 1 ? "red" : "gray"} variant={queuePosition === 1 ? "filled" : "light"}>
                  Queue #{queuePosition} · {queueReason}
                </Badge>
              )}
              <Badge color={getStatusColor(workOrder.status)} variant="light">{workOrder.status}</Badge>
              {unifiedArtwork && <Badge color="violet" variant="light">{workflowStage(workOrder)}</Badge>}
              {unifiedArtwork && (
                <Badge color={job?.plaque_required ? "orange" : "gray"} variant="light">
                  {job?.plaque_required ? "Needs Plaque" : "No Plaque"}
                </Badge>
              )}
              {isDesignStation(workOrder) && (
                <Badge
                  color={order?.design_fee_required
                    ? (order?.design_fee_paid || order?.design_fee_status === "Paid" ? "green" : "orange")
                    : "gray"}
                  variant="filled"
                >
                  {order?.design_fee_required
                    ? (order?.design_fee_paid || order?.design_fee_status === "Paid" ? "Design Fee Paid" : "Design Fee Pending")
                    : "No Design Fee"}
                </Badge>
              )}
              {overdue && <Badge color="red">Overdue</Badge>}
              {hotPriorityJobIds.has(String(workOrder.production_job_id))
                ? <Badge color="red" variant="filled">Hot Priority</Badge>
                : workOrder.priority === "High" && <Badge color="orange">High Priority</Badge>}
            </Group>
            <IconChevronRight size={20} color="var(--mantine-color-dimmed)" />
          </Group>

          <div>
            <Text fw={900} size="lg" lineClamp={2}>{customerName} — {workName}</Text>
            {designWork.workType && (
              <Text size="xs" fw={900} c={`${designWork.color}.4`} mt={4} lineClamp={2}>
                Design Work: {designWork.workType}
              </Text>
            )}
            {designWork.fileName && (
              <Text size="xs" fw={800} c="yellow.4" mt={3} lineClamp={2}>
                Find File: {designWork.fileName}
              </Text>
            )}
            <Text size="sm" c="dimmed" mt={3}>
              {workOrder.assigned_to || "Unassigned"} · Due {formatDate(job?.due_date)} · {getStationAge(workOrder)}
            </Text>
          </div>

          {unifiedArtwork && (
            <Paper withBorder radius="md" p="xs" onClick={(event) => event.stopPropagation()}>
              <Stack gap="xs">
                <SimpleGrid cols={2} spacing="xs">
                  <Select
                    size="xs"
                    label="Stage"
                    data={SHOP_STATIONS}
                    value={artworkDraft(workOrder).stage}
                    allowDeselect={false}
                    disabled={!isAdministrator || Boolean(movingStageId) || workflowStage(workOrder) === "Completed / Archive"}
                    onChange={(value) => updateArtworkDraft(workOrder, "stage", value)}
                  />
                  <Select
                    size="xs"
                    label="Status"
                    data={artworkStatusOptions({ ...workOrder, department: artworkDraft(workOrder).stage })}
                    value={artworkDraft(workOrder).status}
                    allowDeselect={false}
                    disabled={!isAdministrator || savingAction}
                    onChange={(value) => updateArtworkDraft(workOrder, "status", value)}
                  />
                </SimpleGrid>
                <Checkbox
                  size="xs"
                  label="This job needs a plaque"
                  checked={artworkDraft(workOrder).plaqueRequired}
                  disabled={!isAdministrator || savingAction}
                  onChange={(event) => {
                    const nextValue = event.currentTarget.checked;
                    if (!confirmPlaqueUncheck(artworkDraft(workOrder).plaqueRequired, nextValue)) return;
                    updateArtworkDraft(workOrder, "plaqueRequired", nextValue);
                  }}
                />
                {moneyPrivacy.unlocked ? (
                  <NumberInput
                    size="xs"
                    label="Final Sale Price"
                    prefix="$"
                    decimalScale={2}
                    fixedDecimalScale
                    min={0}
                    value={artworkDraft(workOrder).salePrice}
                    disabled={!isAdministrator || savingAction}
                    onChange={(value) => updateArtworkDraft(workOrder, "salePrice", Number(value || 0))}
                  />
                ) : (
                  <Text size="xs" c="dimmed">Final Sale Price: $••••••</Text>
                )}
                {isAdministrator && (workflowStage(workOrder) !== "Completed / Archive" || artworkDraftChanged(workOrder)) && (
                  <Button
                    size="xs"
                    color="red"
                    loading={savingAction || movingStageId === workOrder.id}
                    disabled={!artworkDraftChanged(workOrder)}
                    onClick={() => saveArtworkUpdate(workOrder)}
                  >
                    {workflowStage(workOrder) === "Completed / Archive" ? "Save Final Sale Price" : "Update Stage, Status & Price"}
                  </Button>
                )}
              </Stack>
            </Paper>
          )}

          <Progress value={job?.progress_percent || 0} color="red" size="sm" radius="xl" />

          <Stack gap={6}>
            <Text size="xs" c="dimmed" ta="center">Click the card to view files, notes, materials, and actions</Text>
            {isDesignStation(workOrder) && (
              <Button
                fullWidth
                size="xs"
                color="blue"
                variant="light"
                leftSection={<IconEdit size={15} />}
                onClick={(event) => {
                  event.stopPropagation();
                  openDesignEditor(workOrder);
                }}
              >
                Edit Design Job
              </Button>
            )}
            {workOrder.status === "Ready" && (
              <Button
                fullWidth
                size="xs"
                color="red"
                onClick={(event) => {
                  event.stopPropagation();
                  startWorkOrder(workOrder);
                }}
              >
                Start
              </Button>
            )}
            {workOrder.status === "In Progress" && !isDesignStation(workOrder) && (
              <Button
                fullWidth
                size="xs"
                color="green"
                h="auto"
                mih={40}
                py={8}
                styles={{ label: { whiteSpace: "normal", lineHeight: 1.15, textAlign: "center" } }}
                onClick={(event) => {
                  event.stopPropagation();
                  completeWorkOrder(workOrder);
                }}
              >
                Complete
              </Button>
            )}
            {workOrder.status === "In Progress" && isDesignStation(workOrder) && (
              <Button
                fullWidth
                size="xs"
                color="green"
                onClick={(event) => {
                  event.stopPropagation();
                  approveDesign(workOrder);
                }}
              >
                Completed — Ready to Cut
              </Button>
            )}
          </Stack>
        </Stack>
      </Card>
    );
  }

  return (
    <>
      <MWPageHeader
        title={unifiedArtwork ? "Artwork Workflow" : department === "Design" ? "Design Intake & Queue" : `${department} Queue`}
        subtitle={unifiedArtwork
          ? "One place for every artwork job. Filter the list, then use the dropdowns to move the same job through Design, Laser, Prep, Showroom, pickup, shipping, and completion."
          : department === "Design"
          ? "Add customer design work, track Kory's progress, and hold finished proofs for customer approval."
          : `Only work currently ready or in progress for ${department}.`}
        buttonText={accessLevel === "Design Station Only" ? undefined : (department === "Design" || unifiedArtwork) ? "Add Artwork / Small Job" : "Production Control"}
        onButtonClick={(department === "Design" || unifiedArtwork) ? onCreateDesign : () => setPage("productionControl")}
        secondaryButtonText={unifiedArtwork ? "Hot Priority List" : undefined}
        onSecondaryButtonClick={unifiedArtwork ? () => setPage("myTasks") : undefined}
        showDashboard={accessLevel !== "Design Station Only"}
      />

      {(unifiedArtwork || priorityQueueStation) && (
        <Alert icon={<IconInfoCircle size={18} />} color="red" mb="md" title="Queue Order">
          Jobs sort within each station by rush first, then earliest due date, then oldest time waiting at that station. Queue numbers show the current order and update as jobs move or are completed.
        </Alert>
      )}

      {unifiedArtwork ? (
        <Stack gap="md" mb="md">
          <Alert icon={<IconInfoCircle />} color="blue" title="One job, one record">
            Artwork and small fabrication jobs stay together here. Images, files, customer details, notes, final sale price, and history remain attached while Stage and Status move the job through the shop.
          </Alert>
          {moneyPrivacy.controls}
        </Stack>
      ) : department === "Design" && (
        <Alert icon={<IconInfoCircle />} color="blue" mb="md" title="How design work moves">
          Add the customer request here. New artwork waits for the $50 design fee, Kory or the design team uploads the proof,
          an administrator records customer approval, and the approved job moves to Laser. Artwork already on file skips Design.
        </Alert>
      )}

      {unifiedArtwork && isAdministrator && pendingArtworkUpdates.length > 0 && (
        <Paper
          withBorder
          radius="lg"
          p="md"
          mb="lg"
          style={{
            position: "sticky",
            top: 12,
            zIndex: 30,
            borderColor: "var(--mantine-color-red-6)",
            boxShadow: "0 10px 28px rgba(0, 0, 0, 0.28)",
          }}
        >
          <Group justify="space-between" align="center" wrap="wrap">
            <div>
              <Text fw={900} c="red.4">
                {pendingArtworkUpdates.length} Unsaved Change{pendingArtworkUpdates.length === 1 ? "" : "s"}
              </Text>
              <Text size="sm" c="dimmed">
                Continue through the full list, then save every Stage and Status update together.
              </Text>
            </div>
            <Group>
              <Button
                variant="default"
                disabled={savingAction}
                onClick={() => setArtworkDrafts({})}
              >
                Discard Changes
              </Button>
              <Button
                color="red"
                loading={savingAction}
                onClick={saveAllArtworkUpdates}
              >
                Save All Changes ({pendingArtworkUpdates.length})
              </Button>
            </Group>
          </Group>
        </Paper>
      )}

      {unifiedArtwork && (
        <Card withBorder radius="lg" p="md" mb="lg">
          <Stack gap="sm">
            <div>
              <Text fw={800}>Artwork Pipeline</Text>
              <Text size="sm" c="dimmed">Live totals by stage. Select a stage to see only that work.</Text>
            </div>
            <SimpleGrid cols={{ base: 2, sm: 3, md: 4 }} spacing="xs">
              {stageOverview.map(([label, count]) => {
                const selected = label === "All Active"
                  ? stageFilter === "All Active Stages" && queueFilter === "All"
                  : stageFilter === label;
                return (
                  <Button
                    key={label}
                    size="sm"
                    color={label === "Completed / Archive" ? "gray" : "red"}
                    variant={selected ? "filled" : "light"}
                    h="auto"
                    mih={50}
                    py={9}
                    px={8}
                    styles={{
                      root: { minWidth: 0 },
                      label: { whiteSpace: "normal", lineHeight: 1.15, textAlign: "center", overflow: "visible" },
                    }}
                    onClick={() => selectStageOverview(label)}
                  >
                    {label} ({count})
                  </Button>
                );
              })}
            </SimpleGrid>
          </Stack>
        </Card>
      )}

      {unifiedArtwork && isAdministrator && (
        <Card withBorder radius="lg" p="md" mb="lg">
          <Group justify="space-between" align="flex-end" wrap="wrap">
            <Stack gap={2}>
              <Text fw={800}>Move Multiple Artwork Jobs</Text>
              <Text size="sm" c="dimmed">Select cards below, choose the new stage, and move them together.</Text>
            </Stack>
            <Group align="flex-end" wrap="wrap">
              <Button
                variant="light"
                color="gray"
                onClick={() => setSelectedWorkOrderIds(visibleSelectableOrders().map((workOrder) => workOrder.id))}
              >
                Select All Shown
              </Button>
              <Button
                variant="subtle"
                color="gray"
                disabled={selectedWorkOrderIds.length === 0}
                onClick={() => setSelectedWorkOrderIds([])}
              >
                Clear
              </Button>
              <Button
                variant="light"
                color="orange"
                leftSection={<IconFlag size={16} />}
                disabled={selectedWorkOrderIds.length === 0}
                onClick={openHotPriorityModal}
              >
                Add to Hot Priority List
              </Button>
              <Select
                label={`${selectedWorkOrderIds.length} selected`}
                placeholder="Choose destination"
                data={SHOP_STATIONS}
                value={bulkStage}
                onChange={setBulkStage}
                style={{ minWidth: 220 }}
              />
              <Button
                color="red"
                loading={bulkMoving}
                disabled={!bulkStage || selectedWorkOrderIds.length === 0}
                onClick={moveSelectedArtwork}
              >
                Move Selected
              </Button>
            </Group>
          </Group>
        </Card>
      )}

      <Card withBorder radius="lg" p="md" mb="lg">
        <Group justify="space-between" align="center" wrap="wrap">
          <Stack gap={2}>
            <Text fw={800}>{unifiedArtwork ? "Work Status" : "Queue View"}</Text>
            <Text size="sm" c="dimmed">{unifiedArtwork ? "Narrow the selected stage by its current work status." : "Focus the station team on the work that needs attention now."}</Text>
          </Stack>
          <SimpleGrid cols={{ base: 2, md: 4 }} spacing="xs" style={{ flex: "1 1 620px" }}>
            {[
              ["All", displayedWorkOrders.length],
              ["Ready", readyOrders.length],
              ["In Progress", inProgressOrders.length],
              ["Blocked", blockedOrders.length],
              ...((department === "Design" && !unifiedArtwork)
                ? [["Customer Approval", awaitingApprovalOrders.length]]
                : []),
            ].map(([label, count]) => (
              <Button
                key={label}
                size="sm"
                h="auto"
                mih={46}
                py={8}
                px={8}
                color={label === "Blocked" && count > 0 ? "orange" : "red"}
                variant={queueFilter === label ? "filled" : "light"}
                styles={{
                  root: { minWidth: 0 },
                  label: { whiteSpace: "normal", lineHeight: 1.15, textAlign: "center", overflow: "visible" },
                }}
                onClick={() => setQueueFilter(label)}
              >
                {label} ({count})
              </Button>
            ))}
          </SimpleGrid>
        </Group>
      </Card>

      {loading ? (
        <MWSection title="Loading Queue">
          <Text c="dimmed">Loading {department} work orders...</Text>
        </MWSection>
      ) : (
        <Stack gap="lg">
          {(queueFilter === "All" || queueFilter === "Ready") && (
            <MWSection title="Ready" subtitle={`${readyOrders.length} ready to start`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {readyOrders.length === 0 ? <Text c="dimmed">No work ready to start.</Text> : readyOrders.map((workOrder) => renderQueueCard(workOrder, true))}
              </SimpleGrid>
            </MWSection>
          )}

          {(queueFilter === "All" || queueFilter === "In Progress") && (
            <MWSection title="In Progress" subtitle={`${inProgressOrders.length} currently being worked`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {inProgressOrders.length === 0 ? <Text c="dimmed">No work currently in progress.</Text> : inProgressOrders.map((workOrder) => renderQueueCard(workOrder))}
              </SimpleGrid>
            </MWSection>
          )}

          {(queueFilter === "All" || queueFilter === "Blocked") && (
            <MWSection title="Blocked Work" subtitle={`${blockedOrders.length} waiting on a resolution`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {blockedOrders.length === 0 ? <Text c="dimmed">No blocked work at this station.</Text> : blockedOrders.map((workOrder) => renderQueueCard(workOrder))}
              </SimpleGrid>
            </MWSection>
          )}

          {unifiedArtwork && queueFilter === "All" && needsPlaqueOrders.length > 0 && (
            <MWSection title="Needs Plaque" subtitle={`${needsPlaqueOrders.length} item${needsPlaqueOrders.length === 1 ? "" : "s"} waiting for a plaque`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {needsPlaqueOrders.map((workOrder) => renderQueueCard(workOrder))}
              </SimpleGrid>
            </MWSection>
          )}

          {(department === "Design" || unifiedArtwork) && (queueFilter === "All" || queueFilter === "Customer Approval") && (
            <MWSection title="Customer Approval" subtitle={`${awaitingApprovalOrders.length} awaiting confirmation`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {awaitingApprovalOrders.length === 0 ? (
                  <Text c="dimmed">No designs are awaiting customer approval.</Text>
                ) : (
                  awaitingApprovalOrders.map((workOrder) => renderQueueCard(workOrder))
                )}
              </SimpleGrid>
            </MWSection>
          )}

          {unifiedArtwork && (queueFilter === "All" || queueFilter === "Waiting for Pickup") && (
            <MWSection title="Waiting for Customer Pickup" subtitle={`${waitingPickupOrders.length} completed item${waitingPickupOrders.length === 1 ? "" : "s"} waiting for the customer`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {waitingPickupOrders.length === 0 ? <Text c="dimmed">No artwork is currently waiting for customer pickup.</Text> : waitingPickupOrders.map((workOrder) => renderQueueCard(workOrder))}
              </SimpleGrid>
            </MWSection>
          )}

          {unifiedArtwork && (queueFilter === "All" || queueFilter === "Ready to Ship") && (
            <MWSection title="Ready to Ship" subtitle={`${readyToShipOrders.length} completed item${readyToShipOrders.length === 1 ? "" : "s"} waiting to be shipped`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {readyToShipOrders.length === 0 ? <Text c="dimmed">No artwork is currently ready to ship.</Text> : readyToShipOrders.map((workOrder) => renderQueueCard(workOrder))}
              </SimpleGrid>
            </MWSection>
          )}

          {unifiedArtwork && (queueFilter === "Completed / Archive") && (
            <MWSection title="Completed / Archived Artwork" subtitle={`${archivedOrders.length} completed or removed item${archivedOrders.length === 1 ? "" : "s"}`}>
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3, xl: 4 }} spacing="md" align="start">
                {archivedOrders.length === 0 ? <Text c="dimmed">No completed artwork is in the archive.</Text> : archivedOrders.map((workOrder) => renderQueueCard(workOrder))}
              </SimpleGrid>
            </MWSection>
          )}
        </Stack>
      )}

      <Modal
        opened={Boolean(detailTarget)}
        onClose={() => setDetailTarget(null)}
        title="Work Details & Actions"
        centered
        size="xl"
        scrollAreaComponent={Modal.NativeScrollArea}
      >
        {detailTarget && renderWorkOrder(detailTarget)}
      </Modal>

      <Modal
        opened={Boolean(deleteTarget)}
        onClose={() => !deletingJob && setDeleteTarget(null)}
        title="Delete Artwork Job"
        centered
        closeOnClickOutside={!deletingJob}
        closeOnEscape={!deletingJob}
      >
        <Stack>
          <Alert color="orange" icon={<IconAlertTriangle size={18} />}>
            This removes the job from active queues and places it in Archived Orders. Its customer record, files, notes, and payment history stay saved, and an administrator can restore it later.
          </Alert>
          <Textarea
            label="Reason"
            placeholder="Example: duplicate entry, customer cancelled, or entered by mistake"
            minRows={3}
            value={deleteReason}
            onChange={(event) => setDeleteReason((event?.currentTarget?.value ?? event?.target?.value ?? ""))}
            required
            autoFocus
          />
          <Group justify="flex-end">
            <Button variant="default" disabled={deletingJob} onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button color="red" loading={deletingJob} disabled={!deleteReason.trim()} onClick={deleteArtworkJob}>Delete Job</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={Boolean(editDesignTarget)}
        onClose={() => {
          setEditDesignTarget(null);
          setAdditionalDesignPhotos([]);
          setAdditionalDesignFiles([]);
          setFinishedProductPhotos([]);
        }}
        title="Edit Design Job"
        centered
        size="lg"
        scrollAreaComponent={Modal.NativeScrollArea}
      >
        <Stack gap="md">
          <Alert color="blue" icon={<IconInfoCircle size={18} />}>
            Update the artwork request here. These details appear on the Design Queue card and inside the production job.
          </Alert>
          {editDesignTarget && jobDetails[editDesignTarget.production_job_id]?.order?.design_updated_at && (
            <Text size="xs" c="dimmed">Last saved {new Date(jobDetails[editDesignTarget.production_job_id].order.design_updated_at).toLocaleString()}{jobDetails[editDesignTarget.production_job_id].order.design_updated_by ? ` by ${jobDetails[editDesignTarget.production_job_id].order.design_updated_by}` : ""}</Text>
          )}
          <TextInput
            label="Customer / Order Name"
            description="Changing this corrects only this job. Other orders keep their current customer name."
            placeholder="Enter the correct customer or company"
            required
            value={designDraft.customerName}
            onChange={(event) => {
              const value = (event?.currentTarget?.value ?? event?.target?.value ?? "");
              setDesignDraft((current) => ({ ...current, customerName: value }));
            }}
          />
          <Select
            label="What does Design need to do?"
            data={[
              "New Design Required",
              "Existing Logo — Placement Only",
              "Design Already on File",
              "Customer-Supplied Cut-Ready File",
              "Design Changes Required",
            ]}
            value={designDraft.workType}
            onChange={(value) => setDesignDraft((current) => ({
              ...current,
              workType: value || "New Design Required",
            }))}
            searchable
            allowDeselect={false}
          />
          <TextInput
            label="Existing File Name / Search Name"
            placeholder="Example: AMC_Auto_Sales_Logo.cdr"
            description="Enter the exact CorelDRAW, SVG, DXF, PDF, or customer file name."
            value={designDraft.fileName}
            onChange={(event) => {
              const value = (event?.currentTarget?.value ?? event?.target?.value ?? "");
              setDesignDraft((current) => ({ ...current, fileName: value }));
            }}
          />
          <Textarea
            label="Design / Placement Instructions"
            placeholder="Place the existing logo on the 24-inch flag, centered above the plaque..."
            minRows={4}
            autosize
            value={designDraft.description}
            onChange={(event) => {
              const value = (event?.currentTarget?.value ?? event?.target?.value ?? "");
              setDesignDraft((current) => ({ ...current, description: value }));
            }}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            <DateInput
              label="Required Completion Date"
              placeholder="Select date"
              valueFormat="MMM D, YYYY"
              value={designDraft.dueDate}
              onChange={(value) => setDesignDraft((current) => ({ ...current, dueDate: value }))}
              clearable
            />
            <Select
              label="Priority"
              data={["Normal", "High", "Rush", "Emergency"]}
              value={designDraft.priority}
              onChange={(value) => setDesignDraft((current) => ({
                ...current,
                priority: value || "Normal",
              }))}
              allowDeselect={false}
            />
            <Select
              label="Assigned To"
              placeholder="Select designer"
              data={["Kory", "Lori", "Design Team", "Dan", "Chad", "Shop Team"]}
              value={designDraft.assignedTo}
              onChange={(value) => {
                setDesignDraft((current) => ({ ...current, assignedTo: value || "" }));
              }}
              searchable
              clearable
            />
            <TextInput
              label="Customer Phone"
              value={designDraft.phone}
              onChange={(event) => {
                const value = (event?.currentTarget?.value ?? event?.target?.value ?? "");
                setDesignDraft((current) => ({ ...current, phone: value }));
              }}
            />
            <TextInput
              label="Customer Email"
              type="email"
              value={designDraft.email}
              onChange={(event) => {
                const value = (event?.currentTarget?.value ?? event?.target?.value ?? "");
                setDesignDraft((current) => ({ ...current, email: value }));
              }}
            />
          </SimpleGrid>
          {accessLevel !== "Design Station Only" && (
            <Paper withBorder radius="md" p="md">
              <Stack gap="sm">
                <Switch
                  label="Design fee is required"
                checked={designDraft.feeRequired}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setDesignDraft((current) => ({
                    ...current,
                    feeRequired: checked,
                    feePaid: checked ? current.feePaid : false,
                  }));
                }}
              />
              <Switch
                label="Customer paid the design fee"
                checked={designDraft.feePaid}
                disabled={!designDraft.feeRequired}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setDesignDraft((current) => ({ ...current, feePaid: checked }));
                }}
                />
              </Stack>
            </Paper>
          )}
          <Paper withBorder radius="md" p="md">
            <Stack gap="sm">
              <div>
                <Text fw={800}>Starting Artwork & Reference Photos</Text>
                <Text size="sm" c="dimmed" mb="sm">
                  Customer artwork, sketches, and starting-condition photos. Open or download the original file on any device.
                </Text>
                <DesignImageGallery
                  images={(jobDetails[editDesignTarget?.production_job_id]?.images || []).filter((image) => !isFinishedProductImage(image))}
                  imageHeight={120}
                  emptyMessage="No starting or reference photos have been added."
                  onDelete={isAdministrator ? removeOrderImage : undefined}
                  deletingImageId={deletingImageId}
                />
              </div>
              <div>
                <Text fw={800}>Finished Product Photos</Text>
                <Text size="sm" c="dimmed" mb="sm">
                  Final photos stay with this job and can be opened or downloaded later from a phone, tablet, or computer.
                </Text>
                <DesignImageGallery
                  images={(jobDetails[editDesignTarget?.production_job_id]?.images || []).filter(isFinishedProductImage)}
                  imageHeight={120}
                  emptyMessage="No finished-product photos have been added yet."
                  onDelete={isAdministrator ? removeOrderImage : undefined}
                  deletingImageId={deletingImageId}
                />
              </div>
            </Stack>
          </Paper>
          <Paper withBorder radius="md" p="md">
            <Stack gap="sm">
              <div>
                <Text fw={800}>Attach the Design Source File</Text>
                <Text size="sm" c="dimmed">
                  Link the actual CorelDRAW, DXF, SVG, PDF, or other source file to this job so the team can open or download it later.
                </Text>
              </div>
              <FileButton
                multiple
                accept=".cdr,.dxf,.svg,.pdf,.ai,.eps,.dwg,.plt"
                onChange={(files) => setAdditionalDesignFiles(files || [])}
              >
                {(props) => <Button {...props} variant="light" color="violet" leftSection={<IconNotes size={16} />}>Choose Design File</Button>}
              </FileButton>
              {additionalDesignFiles.length > 0 && (
                <Stack gap={4}>
                  {additionalDesignFiles.map((file, index) => (
                    <Text key={`${file.name}-${index}`} size="sm" fw={700}>{file.name}</Text>
                  ))}
                </Stack>
              )}
              <Button
                color="violet"
                disabled={additionalDesignFiles.length === 0}
                loading={savingAction}
                onClick={() => uploadDesignPhotos(additionalDesignFiles, "Design File")}
              >
                Attach File to This Job
              </Button>
            </Stack>
          </Paper>
          <Paper withBorder radius="md" p="md">
            <Stack gap="sm">
              <div>
                <Text fw={800}>Add More Design Photos</Text>
                <Text size="sm" c="dimmed">
                  Add reference photos, sketches, or artwork to this design job. Existing images stay in place.
                </Text>
              </div>
              <FileButton
                multiple
                accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
                onChange={(files) => setAdditionalDesignPhotos(files || [])}
              >
                {(props) => (
                  <Button {...props} variant="light" color="blue" leftSection={<IconPhoto size={16} />}>
                    Choose Photos
                  </Button>
                )}
              </FileButton>
              {additionalDesignPhotos.length > 0 && (
                <>
                  <Text size="sm" fw={700}>{additionalDesignPhotos.length} photo{additionalDesignPhotos.length === 1 ? "" : "s"} selected</Text>
                  <SelectedPhotoPreviews files={additionalDesignPhotos} />
                </>
              )}
              <Button
                color="blue"
                disabled={additionalDesignPhotos.length === 0}
                loading={savingAction}
                onClick={() => uploadDesignPhotos(additionalDesignPhotos, "Design Reference")}
              >
                Add Photos to This Design Job
              </Button>
            </Stack>
          </Paper>
          <Paper withBorder radius="md" p="md">
            <Stack gap="sm">
              <div>
                <Text fw={800}>Add Finished Product Photos</Text>
                <Text size="sm" c="dimmed">
                  Upload the completed piece before pickup or shipping. These photos remain separate from the starting artwork.
                </Text>
              </div>
              <FileButton
                multiple
                accept="image/png,image/jpeg,image/webp,image/heic,image/heif"
                onChange={(files) => setFinishedProductPhotos(files || [])}
              >
                {(props) => <Button {...props} variant="light" color="green" leftSection={<IconPhoto size={16} />}>Choose Finished Photos</Button>}
              </FileButton>
              {finishedProductPhotos.length > 0 && (
                <>
                  <Text size="sm" fw={700}>{finishedProductPhotos.length} finished photo{finishedProductPhotos.length === 1 ? "" : "s"} selected</Text>
                  <SelectedPhotoPreviews files={finishedProductPhotos} />
                </>
              )}
              <Button
                color="green"
                disabled={finishedProductPhotos.length === 0}
                loading={savingAction}
                onClick={() => uploadDesignPhotos(finishedProductPhotos, "Finished Product")}
              >
                Upload Finished Photos
              </Button>
            </Stack>
          </Paper>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => {
              setEditDesignTarget(null);
              setAdditionalDesignPhotos([]);
              setAdditionalDesignFiles([]);
              setFinishedProductPhotos([]);
            }}>Cancel</Button>
            <Button color="red" loading={savingAction} onClick={saveDesignJob}>Save Design Job</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={Boolean(activityTarget)}
        onClose={() => {
          setActivityTarget(null);
          setActivities([]);
        }}
        title={`${activityTarget?.work_order_number || "Work Order"} History`}
        centered
        size="lg"
      >
        {activityLoading ? <Text c="dimmed">Loading activity history…</Text> : activities.length ? (
          <Stack gap="xs">
            {activities.map((activity) => (
              <Paper key={activity.id} withBorder radius="md" p="sm">
                <Group justify="space-between" align="flex-start">
                  <div>
                    <Text fw={850}>{activity.event_type}</Text>
                    <Text size="xs" c="dimmed">{activity.actor || "Metal Worx Team"}</Text>
                  </div>
                  <Text size="xs" c="dimmed">{new Date(activity.created_at).toLocaleString()}</Text>
                </Group>
                {(activity.from_status || activity.to_status) && <Text size="sm" mt={5}>{activity.from_status || "—"} → {activity.to_status || "—"}</Text>}
                {activity.notes && <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap" }}>{activity.notes}</Text>}
              </Paper>
            ))}
          </Stack>
        ) : <Text c="dimmed">No activity has been recorded for this station yet.</Text>}
      </Modal>

      <Modal
        opened={Boolean(noteTarget)}
        onClose={() => {
          setNoteTarget(null);
          setNoteText("");
        }}
        title="Add Station Note"
        centered
      >
        <Stack>
          <Text size="sm" c="dimmed">
            The note will stay with this job and appear in its workflow history.
          </Text>
          <Textarea
            label="Note"
            placeholder="What was completed, checked, changed, or needs attention?"
            minRows={4}
            value={noteText}
            onChange={(event) => setNoteText((event?.currentTarget?.value ?? event?.target?.value ?? ""))}
            autoFocus
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setNoteTarget(null)}>Cancel</Button>
            <Button color="red" loading={savingAction} disabled={!noteText.trim()} onClick={saveNote}>Save Note</Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={priorityModalOpen}
        onClose={() => setPriorityModalOpen(false)}
        title="Set Hot Priority Work"
        centered
        size="lg"
        fullScreen={false}
        scrollAreaComponent={undefined}
      >
        <Stack gap="sm">
          <Alert color="orange" icon={<IconFlag size={18} />}>
            Set the work needed for each item separately. The list will show the item’s current station.
          </Alert>
          <Stack gap="md">
            {selectedPriorityOrders().map((workOrder) => {
              const checklist = priorityChecklistFor(workOrder);
              return (
                <Paper key={workOrder.id} withBorder radius="md" p="sm">
                  <Stack gap="xs">
                    <Group justify="space-between" align="flex-start">
                      <Text fw={800} size="sm">{priorityItemLabel(workOrder)}</Text>
                      <Badge color="violet" variant="light">Station: {stationFor(workOrder)}</Badge>
                    </Group>
                    <TextInput
                      label="Due date"
                      type="date"
                      value={priorityDueDateFor(workOrder)}
                      onChange={(event) => {
                        const value = event?.currentTarget?.value ?? event?.target?.value ?? "";
                        updatePriorityChecklist(workOrder, "due_date", value);
                      }}
                    />
                    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
                      {[
                        ["needs_cut", "Needs cutting"],
                        ["needs_paint", "Needs paint"],
                        ["needs_powder_coat", "Needs powder coat"],
                        ["needs_prep", "Needs prep / sanding"],
                        ["needs_touch_up", "Needs touch-up"],
                        ["needs_patina", "Needs patina"],
                        ["needs_welding", "Needs welding / fabrication"],
                        ["needs_clear_coat", "Needs clear coat"],
                      ].map(([field, label]) => (
                        <Checkbox
                          key={field}
                          label={label}
                          checked={Boolean(checklist[field])}
                          onChange={(event) => {
                            const checked = Boolean(event?.currentTarget?.checked ?? event?.target?.checked);
                            updatePriorityChecklist(workOrder, field, checked);
                          }}
                        />
                      ))}
                    </SimpleGrid>
                    <Textarea
                      label="Other work needed"
                      placeholder="Additional work for this item"
                      minRows={2}
                      value={checklist.other_requirements || ""}
                      onChange={(event) => {
                        const value = event?.currentTarget?.value ?? event?.target?.value ?? "";
                        updatePriorityChecklist(workOrder, "other_requirements", value);
                      }}
                    />
                    <Textarea
                      label="Notes for the team"
                      placeholder="Color, finish, or anything the team should know"
                      minRows={2}
                      value={checklist.notes || ""}
                      onChange={(event) => {
                        const value = event?.currentTarget?.value ?? event?.target?.value ?? "";
                        updatePriorityChecklist(workOrder, "notes", value);
                      }}
                    />
                  </Stack>
                </Paper>
              );
            })}
          </Stack>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setPriorityModalOpen(false)}>Cancel</Button>
            <Button
              color="orange"
              leftSection={<IconFlag size={16} />}
              loading={prioritySaving}
              disabled={selectedPriorityOrders().length === 0}
              onClick={addSelectedToHotPriority}
            >
              Add to Hot Priority
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={Boolean(bypassTarget)}
        onClose={() => {
          setBypassTarget(null);
          setBypassReason("");
        }}
        title="Administrator Station Bypass"
        centered
      >
        <Stack>
          <Alert color="orange" icon={<IconAlertTriangle size={18} />}>
            This marks the current station complete and releases the next required station. The administrator, reason, and time are permanently recorded.
          </Alert>
          <Textarea
            label="Required bypass reason"
            placeholder="Explain why this work is not required or was completed outside the normal station flow."
            minRows={4}
            value={bypassReason}
            onChange={(event) => setBypassReason((event?.currentTarget?.value ?? event?.target?.value ?? ""))}
            autoFocus
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setBypassTarget(null)}>Cancel</Button>
            <Button color="orange" loading={savingAction} disabled={!bypassReason.trim()} onClick={confirmBypass}>Confirm Bypass</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

export default DepartmentQueue;
