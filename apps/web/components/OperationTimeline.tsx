"use client";

import type { ApprovalRequest, CommandRunRecord, SessionRecord } from "../lib/api";
import { deriveOperationTimeline } from "../lib/operationTimeline";

export function OperationTimeline({
  session,
  approvals,
  commands
}: {
  session?: SessionRecord | null;
  approvals: ApprovalRequest[];
  commands: CommandRunRecord[];
}) {
  const timeline = deriveOperationTimeline(session, approvals, commands);
  if (!timeline) return null;

  return (
    <section className="operationTimeline">
      <header className="operationTimelineHeader">
        <div>
          <strong>{timeline.title}</strong>
          <p>{timeline.subtitle}</p>
          <div className="timelineMeta">
            {timeline.activeTargetLabel ? <span className="sessionBadge ok">Активный target: {timeline.activeTargetLabel}</span> : null}
            {timeline.targetSelectionRequired ? <span className="sessionBadge warn">Нужно выбрать окружение</span> : null}
          </div>
        </div>
        <span className={`timelineOutcome ${timeline.outcome}`}>{labelForState(timeline.outcome)}</span>
      </header>
      <div className="timelineSteps">
        {timeline.steps.map((step) => (
          <article className={`timelineStep ${step.state}`} key={step.label}>
            <span className="timelineDot" />
            <div>
              <div className="timelineLabel">{step.label}</div>
              <p>{step.detail}</p>
            </div>
          </article>
        ))}
      </div>
      {timeline.commandPreview ? <pre className="shell timelineCommand">{timeline.commandPreview}</pre> : null}
    </section>
  );
}

function labelForState(state: "done" | "current" | "pending" | "error" | "skipped") {
  switch (state) {
    case "done":
      return "Готово";
    case "current":
      return "В процессе";
    case "error":
      return "Нужно внимание";
    case "skipped":
      return "Пропущено";
    default:
      return "Ожидает";
  }
}
