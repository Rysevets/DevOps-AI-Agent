import { AppShell } from "../../components/AppShell";

const diagnostics = [
  ["Provider", "local"],
  ["Модель", "devops-qwen36"],
  ["Статус", "online, заглушка"],
  ["Контекст", "32768"],
  ["Thinking", "false"],
  ["Ollama", "http://100.69.171.63:11434"],
  ["Fallback", "qwen3-coder:30b-a3b-q4_K_M"],
  ["Последняя ошибка", "нет"],
  ["Задержка", "не измерялась"],
  ["Токенов/сек", "не измерялось"],
  ["Fallback сработал", "нет"]
];

export default function ModelsPage() {
  return (
    <AppShell title="Модели">
      <section className="operatorPageStack">
        <article className="panel">
          <div className="panelTitle">Диагностика модели</div>
          <div className="policyTable">
            {diagnostics.map(([label, value]) => (
              <div className="policyRow" key={label}>
                <strong>{label}</strong>
                <span>{value}</span>
              </div>
            ))}
          </div>
          <div className="chipRow">
            <button className="chipButton">Пинг модели</button>
            <button className="chipButton">Тест tool reasoning</button>
            <button className="chipButton">Переключить fallback</button>
            <button className="chipButton">Показать latency</button>
          </div>
        </article>
      </section>
    </AppShell>
  );
}
