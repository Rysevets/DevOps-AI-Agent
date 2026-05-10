"use client";

import { Check, Copy, X } from "lucide-react";
import { useState } from "react";
import { type ApprovalRequest, decideApproval } from "../lib/api";
import { presentApproval } from "../lib/approvalPresentation";

export function InlineApprovalCard({
  approval,
  userId,
  onChanged,
  onRunning,
  onDecision
}: {
  approval: ApprovalRequest;
  userId: string;
  onChanged: () => void;
  onRunning?: () => void;
  onDecision: (message: string, output?: string) => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const presentation = presentApproval(approval);
  const strongPhrase = presentation.strongConfirmationPhrase;
  const canApprove = !busy && (!strongPhrase || confirmation === strongPhrase);

  async function decide(approved: boolean) {
    setBusy(true);
    setError("");
    if (approved) onRunning?.();
    try {
      const result = await decideApproval(approval.id, userId, approved, confirmation);
      if (approved) {
        const output = String(result?.output ?? result?.error ?? JSON.stringify(result, null, 2));
        const message = typeof result?.message === "string" ? result.message : result?.ok === false ? "Подтверждение получено, но действие завершилось ошибкой." : "Подтверждение получено. Действие выполнено.";
        onDecision(message, output);
      } else {
        onDecision("Действие отклонено. Ничего не выполнял.");
      }
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="inlineApproval">
      <header className="inlineApprovalHeader">
        <div>
          <strong>Требуется подтверждение</strong>
          <p>{presentation.reason}</p>
        </div>
        <span className={`riskBadge ${presentation.riskTone === "danger" ? "danger" : "warning"}`}>{presentation.riskLabel}</span>
      </header>

      <div className="approvalMeta">
        <span>{presentation.title}</span>
        <span>Tool: {presentation.tool}</span>
        <span>Действие: {presentation.action}</span>
        {presentation.target ? <span>Target: {presentation.target}</span> : null}
        {presentation.masked ? <span>Секреты скрыты</span> : null}
      </div>

      <div className="commandPreview">
        <div className="commandPreviewHeader">
          <span>Команда</span>
          <button title="Скопировать команду" onClick={() => navigator.clipboard?.writeText(presentation.command)}>
            <Copy size={15} />
          </button>
        </div>
        <pre className="shell">{presentation.command || "Превью команды недоступно."}</pre>
      </div>

      {presentation.diff ? (
        <div className="commandPreview">
          <div className="commandPreviewHeader">
            <span>Планируемые изменения</span>
          </div>
          <pre className="shell">{presentation.diff}</pre>
        </div>
      ) : null}

      {strongPhrase ? (
        <label className="strongConfirmation">
          Введите точное подтверждение
          <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} placeholder={strongPhrase} />
        </label>
      ) : null}

      {error ? <p className="approvalError">{error}</p> : null}

      <footer className="approvalActions">
        <button title="Отклонить" disabled={busy} onClick={() => decide(false)}>
          <X size={16} />
          Отклонить
        </button>
        <button className="primaryButton" title="Подтвердить" disabled={!canApprove} onClick={() => decide(true)}>
          <Check size={16} />
          {busy ? "Выполняется..." : "Подтвердить"}
        </button>
      </footer>
    </section>
  );
}
