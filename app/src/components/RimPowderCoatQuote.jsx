import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Divider,
  FileInput,
  Group,
  Modal,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Textarea,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconPlus, IconSettings, IconTrash } from "@tabler/icons-react";

import { supabase } from "../lib/supabase";
import { generateNumber } from "../lib/generateNumber";

const SIZE_TIERS = [
  { value: "15-17", label: "15–17 inch" },
  { value: "18-20", label: "18–20 inch" },
  { value: "21-23", label: "21–23 inch" },
  { value: "24-26", label: "24–26 inch" },
];

const DEFAULT_SETTINGS = {
  laborRate: 150,
  setupFee: 0,
  sizeTiers: {
    "15-17": { laborMinutes: 0, materialsCharge: 0 },
    "18-20": { laborMinutes: 0, materialsCharge: 0 },
    "21-23": { laborMinutes: 0, materialsCharge: 0 },
    "24-26": { laborMinutes: 0, materialsCharge: 0 },
  },
  adders: {
    extraBlasting: 0,
    heavyCorrosion: 0,
    specialtyColor: 0,
    clearCoat: 0,
    multiStage: 0,
  },
};

const CONDITION_OPTIONS = [
  { value: "standard", label: "Normal prep" },
  { value: "extraBlasting", label: "Extra blasting" },
  { value: "heavyCorrosion", label: "Heavy corrosion / old coating" },
];

const FINISH_OPTIONS = [
  { value: "standard", label: "Standard solid color" },
  { value: "specialtyColor", label: "Specialty color" },
  { value: "clearCoat", label: "Standard color + clear coat" },
  { value: "specialtyClear", label: "Specialty color + clear coat" },
  { value: "multiStage", label: "Two color / multi-stage" },
];

function mergeSettings(value) {
  return {
    ...DEFAULT_SETTINGS,
    ...(value || {}),
    sizeTiers: Object.fromEntries(
      SIZE_TIERS.map(({ value: key }) => [
        key,
        {
          ...DEFAULT_SETTINGS.sizeTiers[key],
          ...(value?.sizeTiers?.[key] || {}),
        },
      ]),
    ),
    adders: { ...DEFAULT_SETTINGS.adders, ...(value?.adders || {}) },
  };
}

function money(value) {
  return Number(value || 0).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

function safeFileStem(name) {
  return String(name || "rim-photo")
    .replace(/\.[^/.]+$/, "")
    .replace(/[^a-zA-Z0-9-_]/g, "-");
}

export default function RimPowderCoatQuote({
  opened,
  onClose,
  activeUserName = "Metal Worx Team",
  accessLevel = "",
  setSelectedQuote,
  setSelectedProject,
  setPage,
}) {
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [photoFiles, setPhotoFiles] = useState([]);
  const [taxable, setTaxable] = useState(true);
  const [form, setForm] = useState({
    customerName: "",
    contactName: "",
    phone: "",
    email: "",
    quoteTitle: "",
    notes: "",
    bareWheels: true,
    rows: [{ sizeTier: "15-17", quantity: 4, condition: "standard", finish: "standard" }],
  });

  const canEditSettings = String(accessLevel || "").toLowerCase() === "administrator";

  useEffect(() => {
    if (opened) loadSettings();
  }, [opened]);

  async function loadSettings() {
    setSettingsLoading(true);
    try {
      const { data, error } = await supabase
        .from("rim_coating_pricing_settings")
        .select("settings")
        .eq("id", 1)
        .maybeSingle();
      if (error) throw error;
      setSettings(mergeSettings(data?.settings));
    } catch (error) {
      notifications.show({
        title: "Pricing Settings Could Not Load",
        message: error?.message || "Check the signed-in employee profile and try again.",
        color: "red",
      });
    } finally {
      setSettingsLoading(false);
    }
  }

  function updateForm(field, value) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function updateRow(index, field, value) {
    setForm((current) => ({
      ...current,
      rows: current.rows.map((row, rowIndex) =>
        rowIndex === index ? { ...row, [field]: value } : row,
      ),
    }));
  }

  function addRow() {
    setForm((current) => ({
      ...current,
      rows: [
        ...current.rows,
        { sizeTier: "15-17", quantity: 1, condition: "standard", finish: "standard" },
      ],
    }));
  }

  function removeRow(index) {
    setForm((current) => ({
      ...current,
      rows: current.rows.filter((_, rowIndex) => rowIndex !== index),
    }));
  }

  function updateTierSetting(tier, field, value) {
    setSettings((current) => ({
      ...current,
      sizeTiers: {
        ...current.sizeTiers,
        [tier]: { ...current.sizeTiers[tier], [field]: Number(value || 0) },
      },
    }));
  }

  function updateAdder(field, value) {
    setSettings((current) => ({
      ...current,
      adders: { ...current.adders, [field]: Number(value || 0) },
    }));
  }

  const wheelCount = form.rows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);

  function rowPrice(row) {
    const tier = settings.sizeTiers[row.sizeTier] || { laborMinutes: 0, materialsCharge: 0 };
    let finishAdder = 0;
    if (row.finish === "specialtyColor" || row.finish === "specialtyClear") {
      finishAdder += Number(settings.adders.specialtyColor || 0);
    }
    if (row.finish === "clearCoat" || row.finish === "specialtyClear") {
      finishAdder += Number(settings.adders.clearCoat || 0);
    }
    if (row.finish === "multiStage") {
      finishAdder += Number(settings.adders.multiStage || 0);
    }

    const conditionAdder = Number(settings.adders[row.condition] || 0);
    const labor = Number(tier.laborMinutes || 0) * Number(settings.laborRate || 0) / 60;
    const materials = Number(tier.materialsCharge || 0);
    const setupAllocation = wheelCount > 0 ? Number(settings.setupFee || 0) / wheelCount : 0;
    return labor + materials + conditionAdder + finishAdder + setupAllocation;
  }

  const quoteSubtotal = useMemo(
    () => form.rows.reduce(
      (sum, row) => sum + rowPrice(row) * Number(row.quantity || 0),
      0,
    ),
    [form.rows, settings, wheelCount],
  );
  const taxAmount = taxable ? quoteSubtotal * 0.07 : 0;
  const quoteTotal = quoteSubtotal + taxAmount;
  const pricesReady = form.rows.every((row) => {
    const tier = settings.sizeTiers[row.sizeTier];
    return Number(row.quantity || 0) > 0 && Number(tier?.laborMinutes || 0) > 0;
  });
  const pricingMissing = form.rows.some((row) =>
    Number(settings.sizeTiers[row.sizeTier]?.laborMinutes || 0) <= 0,
  );

  async function saveSettings() {
    if (!canEditSettings || settingsSaving) return;
    setSettingsSaving(true);
    try {
      const payload = mergeSettings(settings);
      const { error } = await supabase
        .from("rim_coating_pricing_settings")
        .upsert({
          id: 1,
          settings: payload,
          updated_at: new Date().toISOString(),
          updated_by: activeUserName,
        }, { onConflict: "id" });
      if (error) throw error;
      setSettingsOpen(false);
      notifications.show({
        title: "Rim Pricing Saved",
        message: "The shared wheel pricing settings are ready for new quotes.",
        color: "green",
      });
    } catch (error) {
      notifications.show({
        title: "Pricing Settings Could Not Be Saved",
        message: error?.message || "Only an active Administrator can change shared rates.",
        color: "red",
      });
    } finally {
      setSettingsSaving(false);
    }
  }

  async function uploadPhotos(quoteId) {
    const failures = [];
    for (let index = 0; index < photoFiles.length; index += 1) {
      const file = photoFiles[index];
      const extension = file.name.split(".").pop();
      const path = quoteId + "/" + Date.now() + "-" + index + "-" + safeFileStem(file.name) + "." + extension;
      try {
        const { error: uploadError } = await supabase.storage
          .from("quote-images")
          .upload(path, file, { cacheControl: "3600", upsert: false });
        if (uploadError) throw uploadError;
        const { data: publicUrl } = supabase.storage.from("quote-images").getPublicUrl(path);
        const { error: rowError } = await supabase.from("project_quote_images").insert({
          quote_id: quoteId,
          image_url: publicUrl.publicUrl,
          caption: file.name,
          image_type: "Wheel Reference",
          show_on_pdf: false,
          sort_order: index + 1,
        });
        if (rowError) {
          await supabase.storage.from("quote-images").remove([path]);
          throw rowError;
        }
      } catch (error) {
        failures.push(file.name + ": " + (error?.message || "upload failed"));
      }
    }
    return failures;
  }

  async function createDraftQuote() {
    if (creating) return;
    if (!form.customerName.trim()) {
      notifications.show({ title: "Customer Required", message: "Enter a customer or company name.", color: "orange" });
      return;
    }
    if (!pricesReady) {
      notifications.show({
        title: "Pricing Setup Needed",
        message: "Open Pricing Setup and enter the labor minutes for each rim size you are quoting.",
        color: "orange",
      });
      return;
    }

    setCreating(true);
    try {
      const quoteNumber = await generateNumber("Quote");
      const quoteDate = new Date().toISOString().slice(0, 10);
      const cleanTitle = form.quoteTitle.trim() || "Rim Powder Coating";
      const lineItems = form.rows.map((row, index) => {
        const tierLabel = SIZE_TIERS.find((tier) => tier.value === row.sizeTier)?.label || row.sizeTier;
        const conditionLabel = CONDITION_OPTIONS.find((option) => option.value === row.condition)?.label || "Normal prep";
        const finishLabel = FINISH_OPTIONS.find((option) => option.value === row.finish)?.label || "Standard solid color";
        return {
          quote_id: null,
          item_type: "Service",
          title: "Sandblast and powder coat " + tierLabel + " rims",
          description: conditionLabel + "; " + finishLabel + "; " + tierLabel + " diameter pricing.",
          quantity: Number(row.quantity || 0),
          unit_price: Number(rowPrice(row).toFixed(2)),
          line_total: Number((rowPrice(row) * Number(row.quantity || 0)).toFixed(2)),
          is_optional: false,
          is_selected: true,
          show_on_pdf: true,
          sort_order: index + 1,
        };
      });

      if (Number(settings.setupFee || 0) > 0) {
        lineItems.push({
          quote_id: null,
          item_type: "Service",
          title: "Batch setup and color change",
          description: "One-time setup charge for this rim coating order.",
          quantity: 1,
          unit_price: Number(settings.setupFee),
          line_total: Number(settings.setupFee),
          is_optional: false,
          is_selected: true,
          show_on_pdf: true,
          sort_order: lineItems.length + 1,
        });
      }

      const subtotal = lineItems.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
      const taxRate = taxable ? 0.07 : 0;
      const tax = subtotal * taxRate;
      const quoteTitle = cleanTitle + " — " + form.customerName.trim();
      const scope = "Sandblast and powder coat " + wheelCount + " rim" + (wheelCount === 1 ? "" : "s") + ".";
      const customerRequirements = form.bareWheels
        ? "Customer will deliver bare rims with tires, TPMS sensors, valve stems, wheel weights, and plastic components removed."
        : "Confirm tire, TPMS sensor, valve stem, wheel weight, and plastic component removal before work is scheduled.";

      const { data: quote, error: quoteError } = await supabase
        .from("project_quotes")
        .insert([{
          quote_number: quoteNumber,
          project_id: null,
          quote_type: "Standalone Quote",
          customer_name: form.customerName.trim(),
          company_name: form.customerName.trim(),
          contact_name: form.contactName.trim() || form.customerName.trim(),
          contact_phone: form.phone.trim() || null,
          contact_email: form.email.trim() || null,
          project_name: quoteTitle,
          quote_title: quoteTitle,
          prepared_by: activeUserName,
          assigned_to: activeUserName,
          quote_date: quoteDate,
          valid_until: new Date(Date.now() + 15 * 86400000).toISOString().slice(0, 10),
          status: "Draft",
          is_active: true,
          subtotal: Number(subtotal.toFixed(2)),
          tax_rate: taxRate,
          tax_amount: Number(tax.toFixed(2)),
          total_amount: Number((subtotal + tax).toFixed(2)),
          tax_treatment: taxable ? "plus" : "exempt",
          quote_layout: "Detailed Fabrication",
          scope_of_work: scope + "\n\n" + form.rows.map((row) => {
            const tierLabel = SIZE_TIERS.find((tier) => tier.value === row.sizeTier)?.label || row.sizeTier;
            const finishLabel = FINISH_OPTIONS.find((option) => option.value === row.finish)?.label || "Standard solid color";
            return Number(row.quantity || 0) + " × " + tierLabel + " rims — " + finishLabel;
          }).join("\n"),
          included_services: "Media blasting and single color powder coating, with selected preparation and finish upgrades.",
          exclusions: "Tire mounting or dismounting, TPMS service, wheel repair, and additional work not listed above.",
          customer_responsibilities: customerRequirements,
          price_notes: form.notes.trim(),
          assumptions: "Final price may be adjusted if inspection finds damage, corrosion, or prior coatings beyond the selected condition.",
          disclaimer: "Final scope and price are subject to inspection and customer approval.",
        }])
        .select()
        .single();
      if (quoteError) throw quoteError;

      const itemRows = lineItems.map((item) => ({ ...item, quote_id: quote.id }));
      const { error: itemError } = await supabase.from("project_quote_items").insert(itemRows);
      if (itemError) throw itemError;
      const photoFailures = await uploadPhotos(quote.id);

      setSelectedQuote(quote);
      setSelectedProject(null);
      notifications.show({
        title: "Rim Quote Draft Created",
        message: quoteNumber + " is ready for review in Quote Builder." +
          (photoFailures.length ? " Some photos need to be attached again." : ""),
        color: photoFailures.length ? "orange" : "green",
      });
      setPage("quoteBuilder");
      onClose();
    } catch (error) {
      notifications.show({
        title: "Rim Quote Could Not Be Created",
        message: error?.message || "Please try again.",
        color: "red",
      });
    } finally {
      setCreating(false);
    }
  }

  const subtotalText = money(quoteSubtotal);
  const taxText = money(taxAmount);

  return (
    <>
      <Modal
        opened={opened}
        onClose={onClose}
        title="Rim Powder Coat Quote"
        centered
        size="xl"
        scrollAreaComponent={Modal.NativeScrollArea}
      >
        <Stack gap="md">
          <Alert color="blue">
            Add one row per rim size. The estimate calculates blasting and coating labor, material charges, condition and finish add-ons, and the shared setup fee.
          </Alert>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label="Customer / Company" required value={form.customerName} onChange={(event) => updateForm("customerName", event.currentTarget.value)} />
            <TextInput label="Contact Name" value={form.contactName} onChange={(event) => updateForm("contactName", event.currentTarget.value)} />
            <TextInput label="Phone" value={form.phone} onChange={(event) => updateForm("phone", event.currentTarget.value)} />
            <TextInput label="Email" type="email" value={form.email} onChange={(event) => updateForm("email", event.currentTarget.value)} />
            <TextInput label="Quote / Job Name" placeholder="Rim Powder Coating" value={form.quoteTitle} onChange={(event) => updateForm("quoteTitle", event.currentTarget.value)} />
            <FileInput label="Rim photos" placeholder="Attach reference photos" accept="image/png,image/jpeg,image/webp" multiple value={photoFiles} onChange={(files) => setPhotoFiles(files || [])} />
          </SimpleGrid>

          <Group justify="space-between" align="center">
            <div>
              <Text fw={800}>Rim sizes and quantities</Text>
              <Text size="sm" c="dimmed">Use separate rows for staggered sets or different wheel sizes.</Text>
            </div>
            <Button variant="light" leftSection={<IconPlus size={16} />} onClick={addRow}>Add size</Button>
          </Group>

          <Stack gap="sm">
            {form.rows.map((row, index) => (
              <Card key={index} withBorder radius="md" p="sm">
                <Stack gap="sm">
                  <Group justify="space-between">
                    <Badge color="red">Rim Group {index + 1}</Badge>
                    {form.rows.length > 1 && (
                      <Button size="compact-sm" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={() => removeRow(index)}>Remove</Button>
                    )}
                  </Group>
                  <SimpleGrid cols={{ base: 1, sm: 2, lg: 4 }}>
                    <Select label="Rim diameter" data={SIZE_TIERS} value={row.sizeTier} onChange={(value) => updateRow(index, "sizeTier", value || "15-17")} allowDeselect={false} />
                    <NumberInput label="Quantity" min={1} step={1} decimalScale={0} value={row.quantity} onChange={(value) => updateRow(index, "quantity", Number(value || 1))} />
                    <Select label="Condition" data={CONDITION_OPTIONS} value={row.condition} onChange={(value) => updateRow(index, "condition", value || "standard")} allowDeselect={false} />
                    <Select label="Finish" data={FINISH_OPTIONS} value={row.finish} onChange={(value) => updateRow(index, "finish", value || "standard")} allowDeselect={false} />
                  </SimpleGrid>
                  <Group justify="space-between">
                    <Text size="sm" c="dimmed">Price per rim: {money(rowPrice(row))}</Text>
                    <Text size="sm" fw={800}>Line total: {money(rowPrice(row) * Number(row.quantity || 0))}</Text>
                  </Group>
                </Stack>
              </Card>
            ))}
          </Stack>

          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            <Stack gap="xs">
              <Checkbox label="Add 7% sales tax" checked={taxable} onChange={(event) => setTaxable(event.currentTarget.checked)} />
              <Checkbox label="Rims will be delivered bare, with tires and hardware removed" checked={form.bareWheels} onChange={(event) => updateForm("bareWheels", event.currentTarget.checked)} />
              {!form.bareWheels && <Alert color="orange" py="xs">The quote will flag tire and hardware removal for confirmation before scheduling.</Alert>}
              <Textarea label="Quote notes" placeholder="Color choice, vehicle details, or inspection notes" minRows={3} value={form.notes} onChange={(event) => updateForm("notes", event.currentTarget.value)} />
            </Stack>
            <Paper withBorder radius="md" p="md">
              <Stack gap="xs">
                <Group justify="space-between"><Text>Wheels</Text><Text fw={700}>{wheelCount}</Text></Group>
                <Group justify="space-between"><Text>Subtotal</Text><Text fw={800}>{subtotalText}</Text></Group>
                <Group justify="space-between"><Text>Sales tax</Text><Text fw={700}>{taxText}</Text></Group>
                <Divider />
                <Group justify="space-between"><Title order={4}>Quote total</Title><Title order={4}>{money(quoteTotal)}</Title></Group>
                {pricingMissing && <Alert color="orange" py="xs">Pricing is not set for one or more selected rim sizes. Ask an Administrator to complete Pricing Setup.</Alert>}
              </Stack>
            </Paper>
          </SimpleGrid>

          <Group justify="space-between" wrap="wrap">
            {canEditSettings ? (
              <Button variant="light" color="gray" leftSection={<IconSettings size={16} />} onClick={() => setSettingsOpen(true)}>
                Pricing Setup
              </Button>
            ) : <Text size="xs" c="dimmed">Rim pricing is managed by an Administrator.</Text>}
            <Group>
              <Button variant="default" onClick={onClose}>Cancel</Button>
              <Button color="red" loading={creating} disabled={!pricesReady || !form.customerName.trim()} onClick={createDraftQuote}>
                Create Draft Quote
              </Button>
            </Group>
          </Group>
        </Stack>
      </Modal>

      <Modal
        opened={settingsOpen}
        onClose={() => !settingsSaving && setSettingsOpen(false)}
        title="Rim Pricing Setup"
        centered
        size="lg"
        closeOnClickOutside={!settingsSaving}
        closeOnEscape={!settingsSaving}
      >
        <Stack>
          <Alert color="blue">
            Set the customer billing rates for one standard rim at each size. Labor uses $ per hour and minutes per rim; material and add-on fields are customer charges.
          </Alert>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <NumberInput label="Labor rate per hour" prefix="$" min={0} decimalScale={2} value={settings.laborRate} onChange={(value) => setSettings((current) => ({ ...current, laborRate: Number(value || 0) }))} />
            <NumberInput label="One-time setup charge per quote" prefix="$" min={0} decimalScale={2} value={settings.setupFee} onChange={(value) => setSettings((current) => ({ ...current, setupFee: Number(value || 0) }))} />
          </SimpleGrid>

          <Text fw={800}>Base processing by rim size</Text>
          <Stack gap="xs">
            {SIZE_TIERS.map(({ value, label }) => (
              <Card key={value} withBorder radius="md" p="sm">
                <Stack gap="xs">
                  <Text fw={700}>{label}</Text>
                  <SimpleGrid cols={{ base: 1, sm: 2 }}>
                    <NumberInput label="Hands-on minutes per rim" min={0} decimalScale={0} value={settings.sizeTiers[value].laborMinutes} onChange={(next) => updateTierSetting(value, "laborMinutes", next)} />
                    <NumberInput label="Powder + consumables charge per rim" prefix="$" min={0} decimalScale={2} value={settings.sizeTiers[value].materialsCharge} onChange={(next) => updateTierSetting(value, "materialsCharge", next)} />
                  </SimpleGrid>
                </Stack>
              </Card>
            ))}
          </Stack>

          <Text fw={800}>Condition and finish add-ons per rim</Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <NumberInput label="Extra blasting" prefix="$" min={0} decimalScale={2} value={settings.adders.extraBlasting} onChange={(value) => updateAdder("extraBlasting", value)} />
            <NumberInput label="Heavy corrosion / old coating" prefix="$" min={0} decimalScale={2} value={settings.adders.heavyCorrosion} onChange={(value) => updateAdder("heavyCorrosion", value)} />
            <NumberInput label="Specialty color" prefix="$" min={0} decimalScale={2} value={settings.adders.specialtyColor} onChange={(value) => updateAdder("specialtyColor", value)} />
            <NumberInput label="Clear coat" prefix="$" min={0} decimalScale={2} value={settings.adders.clearCoat} onChange={(value) => updateAdder("clearCoat", value)} />
            <NumberInput label="Two color / multi-stage" prefix="$" min={0} decimalScale={2} value={settings.adders.multiStage} onChange={(value) => updateAdder("multiStage", value)} />
          </SimpleGrid>

          <Group justify="flex-end">
            <Button variant="default" disabled={settingsSaving} onClick={() => setSettingsOpen(false)}>Cancel</Button>
            <Button color="red" loading={settingsSaving} onClick={saveSettings}>Save Shared Pricing</Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
