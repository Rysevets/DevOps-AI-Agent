import { AppShell } from "../../components/AppShell";
import { SessionsConsole } from "../../components/SessionsConsole";

export default function SessionsPage() {
  return (
    <AppShell title="Сессии">
      <SessionsConsole />
    </AppShell>
  );
}
