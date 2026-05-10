import { AppShell } from "../../components/AppShell";

const risks = [
  ["READ_ONLY", "да", "нет", "нет"],
  ["WRITE", "нет", "да", "нет"],
  ["CREATE", "нет", "да", "нет"],
  ["EDIT", "нет", "да", "нет"],
  ["DELETE", "нет", "да", "подтверждение вводом"],
  ["DEPLOY", "нет", "да", "нет"],
  ["INSTALL", "нет", "да", "нет"],
  ["DESTRUCTIVE", "нет", "да", "подтверждение вводом"],
  ["SECRET_ACCESS", "нет", "явное approval", "по умолчанию"],
  ["NETWORK_SCAN", "нет", "да", "внешние диапазоны"],
  ["DANGEROUS", "нет", "да", "команды стирания диска"]
];

export default function PoliciesPage() {
  return (
    <AppShell title="Политики">
      <section className="operatorPageStack">
        <article className="panel">
          <div className="panelTitle">Матрица risk-политик</div>
          <div className="policyTable policyTableHeader">
            <div>Тип риска</div>
            <div>Автозапуск</div>
            <div>Требует approval</div>
            <div>Блокируется</div>
          </div>
          <div className="policyTable">
            {risks.map(([risk, autoRun, approval, blocked]) => (
              <div className="policyRow policyGridRow" key={risk}>
                <strong>{risk}</strong>
                <span>{autoRun}</span>
                <span>{approval}</span>
                <span>{blocked}</span>
              </div>
            ))}
          </div>
        </article>
        <article className="panel">
          <div className="panelTitle">Гейты опасных действий</div>
          <div className="settingsList">
            <label><input type="checkbox" defaultChecked /> Разрешать установку пакетов после approval</label>
            <label><input type="checkbox" defaultChecked /> Разрешать docker compose down после approval</label>
            <label><input type="checkbox" defaultChecked /> Всегда блокировать команды стирания диска</label>
            <label><input type="checkbox" /> Блокировать чтение секретов без явного approval</label>
          </div>
          <label>
            Пример typed confirmation
            <input placeholder="Введите: DELETE /path" />
          </label>
        </article>
      </section>
    </AppShell>
  );
}
