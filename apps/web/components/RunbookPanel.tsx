"use client";

import { ClipboardCheck, RotateCcw, ShieldCheck } from "lucide-react";
import type { MemoryItem } from "../lib/api";

export function RunbookPanel({
  memories,
  onUse
}: {
  memories: MemoryItem[];
  onUse: (prompt: string) => void;
}) {
  const runbooks = memories.filter((item) => item.kind === "deployment_runbook");
  return (
    <section className="panel runbooks">
      <div className="panelTitle">Runbooks</div>
      {runbooks.length === 0 ? <p className="muted">Runbooks для деплоя пока не сохранены.</p> : null}
      {runbooks.slice(0, 4).map((item, index) => {
        const metadata = item.metadata ?? {};
        const app = String(metadata.app ?? "deployment");
        const host = String(metadata.host ?? "");
        const installDir = String(metadata.installDir ?? "");
        const status = String(metadata.status ?? "unknown");
        return (
          <article className="runbookItem" key={`${app}-${index}`}>
            <header>
              <strong>{app}</strong>
              <span className={`runbookStatus ${status}`}>{status}</span>
            </header>
            <p>{host || "local/session"}{installDir ? ` · ${installDir}` : ""}</p>
            <pre className="shell">{compactRunbook(item.content)}</pre>
            <div className="runbookActions">
              <button title="Проверить по runbook" onClick={() => onUse(buildVerifyPrompt(item))}>
                <ShieldCheck size={15} />
                Проверить
              </button>
              <button title="Rollback по runbook" onClick={() => onUse(buildRollbackPrompt(item))}>
                <RotateCcw size={15} />
                Rollback
              </button>
              <button title="Открыть runbook в чате" onClick={() => onUse(`Покажи и объясни сохранённый deployment runbook для ${app}.`)}>
                <ClipboardCheck size={15} />
                Использовать
              </button>
            </div>
          </article>
        );
      })}
    </section>
  );
}

function buildVerifyPrompt(item: MemoryItem) {
  const metadata = item.metadata ?? {};
  const app = String(metadata.app ?? "приложения");
  const host = String(metadata.host ?? "");
  const installDir = String(metadata.installDir ?? "");
  const target = host ? `на сервере ssh ${host}` : "в текущей среде";
  return `По сохранённому runbook проверь деплой ${app} ${target}${installDir ? ` в ${installDir}` : ""}. Выполни только read-only verify: compose ps, health/readiness и logs tail.`;
}

function buildRollbackPrompt(item: MemoryItem) {
  const metadata = item.metadata ?? {};
  const app = String(metadata.app ?? "приложения");
  const host = String(metadata.host ?? "");
  const installDir = String(metadata.installDir ?? "");
  const target = host ? `на сервере ssh ${host}` : "в текущей среде";
  return `По сохранённому runbook подготовь rollback для ${app} ${target}${installDir ? ` в ${installDir}` : ""}. Покажи команду отката и запроси подтверждение перед выполнением.`;
}

function compactRunbook(content: string) {
  const lines = content.split("\n");
  const keep = lines.filter((line) => /^- (host|install_dir|compose_project|url|status|docker compose|curl)|^Deployment runbook|^Rollback commands|^Verify commands/i.test(line));
  return (keep.length ? keep : lines).slice(0, 12).join("\n");
}
