"use client";

export function DiffViewer({ diff }: { diff: string }) {
  return (
    <section className="panel diff">
      <div className="panelTitle">Просмотр diff</div>
      <pre className="shell">{diff || "Diff пока не загружен."}</pre>
    </section>
  );
}
