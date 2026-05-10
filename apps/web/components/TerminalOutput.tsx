"use client";

export function TerminalOutput({ output }: { output: string }) {
  return (
    <section className="panel terminal">
      <div className="panelTitle">Вывод терминала</div>
      <pre className="shell">{output || "$ жду вывод tool"}</pre>
    </section>
  );
}
