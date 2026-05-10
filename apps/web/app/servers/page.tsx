import { AppShell } from "../../components/AppShell";
import { ServersConsole } from "../../components/ServersConsole";

export default function ServersPage() {
  return (
    <AppShell title="Серверы">
      <ServersConsole />
    </AppShell>
  );
}
