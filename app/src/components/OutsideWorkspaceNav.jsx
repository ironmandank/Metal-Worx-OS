import { Badge, Button, Card, Group, Text } from "@mantine/core";
import {
  IconCalendarEvent,
  IconFileSpreadsheet,
  IconLayoutDashboard,
  IconPackage,
} from "@tabler/icons-react";

const AREAS = [
  { key: "projects", page: "projects", label: "Projects Board", icon: IconLayoutDashboard, color: "red" },
  { key: "calendar", page: "calendar", label: "Calendar", icon: IconCalendarEvent, color: "blue" },
  { key: "quoteCenter", page: "quoteCenter", label: "Quotes", icon: IconFileSpreadsheet, color: "violet" },
  { key: "procurement", page: "procurement", label: "Materials", icon: IconPackage, color: "orange" },
];

export default function OutsideWorkspaceNav({ current, setPage, onNavigate }) {
  function navigate(area) {
    if (onNavigate) {
      onNavigate(area.key);
      return;
    }
    setPage(area.page === "calendar" ? "fieldSchedule" : area.page);
  }

  return (
    <Card withBorder radius="lg" p="sm">
      <Group justify="space-between" align="center" mb="sm" px={4} wrap="wrap">
        <div>
          <Text fw={900}>Outside Projects</Text>
          <Text size="xs" c="dimmed">One job record connects the board, schedule, quotes, and materials.</Text>
        </div>
        <Badge color="green" variant="light">Shared workspace</Badge>
      </Group>
      <Group gap="xs" grow wrap="wrap">
        {AREAS.map((area) => {
          const active = current === area.key;
          const Icon = area.icon;
          return (
            <Button
              key={area.key}
              type="button"
              variant={active ? "filled" : "light"}
              color={area.color}
              leftSection={<Icon size={17} />}
              aria-current={active ? "page" : undefined}
              onClick={() => navigate(area)}
              styles={{ root: { minWidth: 120 }, label: { whiteSpace: "nowrap" } }}
            >
              {area.label}
            </Button>
          );
        })}
      </Group>
    </Card>
  );
}
