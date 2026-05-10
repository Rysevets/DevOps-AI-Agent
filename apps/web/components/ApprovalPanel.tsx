"use client";

import { Check, X } from "lucide-react";
import { useState } from "react";
import { cleanupApprovals, type ApprovalRequest, decideApproval } from "../lib/api";
import { presentApproval } from "../lib/approvalPresentation";

export function ApprovalPanel({
  approvals,
  sessionId,
  userId,
  onChanged,
  onResult,
  onRunning,
  onDecision
}: {
  approvals: ApprovalRequest[];
  sessionId: string;
  userId: string;
  onChanged: () => void;
  onResult?: (output: string) => void;
  onRunning?: () => void;
  onDecision?: (message: string, output?: string) => void;
}) {
  const [phrases, setPhrases] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const [cleaning, setCleaning] = useState(false);
  return (
    <section className="panel">
      <div className="panelTitle row between">
        <span>Подтверждения</span>
        <button
          title="Очистить зависшие approvals"
          disabled={cleaning}
          onClick={async () => {
            setCleaning(true);
            try {
              const result = await cleanupApprovals({ userId, excludeSessionId: sessionId, olderThanMinutes: 5 });
              onDecision?.(
                result.cleaned > 0
                  ? `Очистил зависшие approvals вне текущей сессии: ${result.cleaned}.`
                  : "Зависших approvals вне текущей сессии не нашёл."
              );
              onChanged();
            } finally {
              setCleaning(false);
            }
          }}
        >
          {cleaning ? "Очищаю..." : "Очистить зависшие"}
        </button>
      </div>
      {approvals.length === 0 ? <p className="muted">Ожидающих подтверждений нет.</p> : null}
      {approvals.map((approval) => {
        const presentation = presentApproval(approval);
        return (
        <article className="approval" key={approval.id}>
          <div className="approvalHead">
            <strong>{presentation.riskLabel}</strong>
            <span>{approval.status}</span>
          </div>
          <p>{presentation.reason}</p>
          <div className="approvalMeta">
            <span>{presentation.title}</span>
            <span>Tool: {presentation.tool}</span>
            <span>Action: {presentation.action}</span>
            {presentation.target ? <span>Target: {presentation.target}</span> : null}
            {presentation.masked ? <span>Секреты скрыты</span> : null}
          </div>
          <div className="commandPreview">
            <div className="commandPreviewHeader">
              <span>Команда</span>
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
          {presentation.strongConfirmationPhrase ? (
            <label>
              Confirmation
              <input
                value={phrases[approval.id] ?? ""}
                onChange={(event) => setPhrases({ ...phrases, [approval.id]: event.target.value })}
                placeholder={presentation.strongConfirmationPhrase}
              />
            </label>
          ) : null}
          <div className="row">
            <button
              title="Подтвердить"
              disabled={Boolean(running[approval.id])}
              onClick={async () => {
                setRunning({ ...running, [approval.id]: true });
                onRunning?.();
                try {
                  const result = await decideApproval(approval.id, userId, true, phrases[approval.id]);
                  const output = String(result?.output ?? result?.error ?? JSON.stringify(result, null, 2));
                  const message =
                    typeof result?.message === "string"
                      ? result.message
                      : result?.ok === false
                        ? "Подтверждение получено, но действие завершилось ошибкой."
                        : "Подтверждение получено. Действие выполнено.";
                  if (onResult) onResult(output);
                  onDecision?.(message, output);
                  onChanged();
                } finally {
                  setRunning((items) => ({ ...items, [approval.id]: false }));
                }
              }}
            >
              <Check size={16} />
              {running[approval.id] ? "Выполняется..." : null}
            </button>
            <button
              title="Отклонить"
              onClick={async () => {
                await decideApproval(approval.id, userId, false);
                onDecision?.("Действие отклонено. Ничего не выполнял.");
                onChanged();
              }}
            >
              <X size={16} />
            </button>
          </div>
        </article>
      )})}
    </section>
  );
}
