import { AppShell } from "./AppShell";

export function PlaceholderPage({ title, items }: { title: string; items: string[] }) {
  return (
    <AppShell title={title}>
      <section className="placeholderGrid">
        {items.map((item) => (
          <article className="panel" key={item}>
            <div className="panelTitle">{item}</div>
            <p className="muted">Production adapter уже размечен; следующим шагом подключается API-источник и policy gates.</p>
          </article>
        ))}
      </section>
    </AppShell>
  );
}
