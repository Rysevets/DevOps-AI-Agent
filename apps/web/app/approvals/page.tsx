import { AppShell } from "../../components/AppShell";
import { ApprovalsConsole } from "../../components/ApprovalsConsole";

export default function ApprovalsPage() {
  return (
    <AppShell title="Подтверждения">
      <ApprovalsConsole />
    </AppShell>
  );
}
