import { AppShell } from "../../components/AppShell";
import { ProjectsConsole } from "../../components/ProjectsConsole";

export default function ProjectsPage() {
  return (
    <AppShell title="Проекты">
      <ProjectsConsole />
    </AppShell>
  );
}
