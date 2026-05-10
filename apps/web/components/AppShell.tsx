import Link from "next/link";

const nav: Array<[string, string]> = [
  ["Чат", "/chat"],
  ["Сессии", "/sessions"],
  ["Проекты", "/projects"],
  ["Серверы", "/servers"],
  ["Файлы", "/files"],
  ["Терминал", "/terminal"],
  ["Подтверждения", "/approvals"],
  ["Логи", "/logs"],
  ["Безопасность", "/security-audit"],
  ["Модели", "/models"],
  ["Политики", "/policies"],
  ["Настройки", "/settings"]
];

export function AppShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="appShell">
      <aside className="navRail">
        <h1>DevOps Agent</h1>
        <nav>
          {nav.map(([label, href]) => (
            <Link key={href} href={href}>
              {label}
            </Link>
          ))}
        </nav>
      </aside>
      <section className="pagePane">
        <header className="pageHeader">
          <h2>{title}</h2>
        </header>
        {children}
      </section>
    </main>
  );
}
