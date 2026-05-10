"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { cleanupApprovals, decideApproval, fetchApprovals, fetchProjects, fetchServers, fetchSessions, type ApprovalRequest, type ProjectInventoryRecord, type ServerInventoryRecord, type SessionRecord } from "../lib/api";
import { describeActiveTarget } from "../lib/activeTarget";
import { presentApproval } from "../lib/approvalPresentation";
import { buildSessionFollowupPrompt, sessionChatHref, sessionProjectHref, sessionServerHref } from "../lib/sessionNavigation";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";

export function ApprovalsConsole() {
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [projects, setProjects] = useState<ProjectInventoryRecord[]>([]);
  const [servers, setServers] = useState<ServerInventoryRecord[]>([]);
  const [selectedApprovalId, setSelectedApprovalId] = useState("");
  const [query, setQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");
  const [sessionFilter, setSessionFilter] = useState("all");
  const [environmentFilter, setEnvironmentFilter] = useState("all");
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const [phrases, setPhrases] = useState<Record<string, string>>({});
  const [activity, setActivity] = useState("");
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    refresh().catch(() => undefined);
  }, []);

  const sessionMap = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions]);
  const environmentOptions = useMemo(() => {
    return [...new Set(sessions.map((session) => describeActiveTarget(isRecord(session.task_state) ? session.task_state : null).environment).filter(Boolean))].sort();
  }, [sessions]);

  const filteredApprovals = useMemo(() => {
    return approvals.filter((approval) => {
      const session = approval.session_id ? sessionMap.get(approval.session_id) : null;
      const activeTarget = describeActiveTarget(isRecord(session?.task_state) ? session.task_state : null);
      const haystack = [
        approval.id,
        approval.session_id ?? "",
        approval.risk_level,
        approval.reason,
        approval.command ?? "",
        approval.payload?.tool ?? "",
        approval.payload?.action ?? "",
        approval.payload?.preview?.target ?? "",
        activeTarget.label,
        activeTarget.environment
      ]
        .join(" ")
        .toLowerCase();
      if (riskFilter !== "all" && approval.risk_level !== riskFilter) return false;
      if (sessionFilter !== "all" && approval.session_id !== sessionFilter) return false;
      if (environmentFilter !== "all" && activeTarget.environment !== environmentFilter) return false;
      if (query.trim() && !haystack.includes(query.trim().toLowerCase())) return false;
      return true;
    });
  }, [approvals, environmentFilter, query, riskFilter, sessionFilter, sessionMap]);

  const selectedApproval = useMemo(() => {
    return filteredApprovals.find((approval) => approval.id === selectedApprovalId) ?? filteredApprovals[0] ?? null;
  }, [filteredApprovals, selectedApprovalId]);
  const selectedPresentation = useMemo(() => (selectedApproval ? presentApproval(selectedApproval) : null), [selectedApproval]);

  const oldestMinutes = useMemo(() => {
    const created = approvals
      .map((approval) => approval.created_at)
      .filter(Boolean)
      .map((value) => new Date(String(value)).getTime())
      .filter((value) => Number.isFinite(value));
    if (created.length === 0) return 0;
    return Math.max(0, Math.round((Date.now() - Math.min(...created)) / 60000));
  }, [approvals]);

  async function refresh() {
    const [approvalRows, sessionRows, projectRows, serverRows] = await Promise.all([
      fetchApprovals(),
      fetchSessions(DEFAULT_USER_ID),
      fetchProjects(DEFAULT_USER_ID),
      fetchServers(DEFAULT_USER_ID)
    ]);
    setApprovals(approvalRows);
    setSessions(sessionRows);
    setProjects(projectRows);
    setServers(serverRows);
    setSelectedApprovalId((current) => current || approvalRows[0]?.id || "");
  }

  async function handleDecision(approval: ApprovalRequest, approved: boolean) {
    setRunning((current) => ({ ...current, [approval.id]: true }));
    try {
      const result = await decideApproval(approval.id, DEFAULT_USER_ID, approved, phrases[approval.id]);
      setActivity(
        approved
          ? typeof result?.message === "string"
            ? result.message
            : "Подтверждение отправлено."
          : "Действие отклонено. Ничего не выполнял."
      );
      await refresh();
    } catch (error) {
      setActivity(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning((current) => ({ ...current, [approval.id]: false }));
    }
  }

  async function handleCleanup() {
    setCleaning(true);
    try {
      const result = await cleanupApprovals({ userId: DEFAULT_USER_ID, olderThanMinutes: 5 });
      setActivity(result.cleaned > 0 ? `Очистил зависшие approvals: ${result.cleaned}.` : "Зависших approvals не нашёл.");
      await refresh();
    } catch (error) {
      setActivity(error instanceof Error ? error.message : String(error));
    } finally {
      setCleaning(false);
    }
  }

  return (
    <section className="approvalsConsole">
      <div className="approvalsToolbar">
        <label>
          Поиск
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="команда, target, причина, сессия" />
        </label>
        <label>
          Риск
          <select value={riskFilter} onChange={(event) => setRiskFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="READ_ONLY">READ_ONLY</option>
            <option value="WRITE">WRITE</option>
            <option value="CREATE">CREATE</option>
            <option value="DEPLOY">DEPLOY</option>
            <option value="INSTALL">INSTALL</option>
            <option value="DESTRUCTIVE">DESTRUCTIVE</option>
            <option value="DANGEROUS">DANGEROUS</option>
          </select>
        </label>
        <label>
          Сессия
          <select value={sessionFilter} onChange={(event) => setSessionFilter(event.target.value)}>
            <option value="all">Все сессии</option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {shortId(session.id)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Окружение
          <select value={environmentFilter} onChange={(event) => setEnvironmentFilter(event.target.value)}>
            <option value="all">Все окружения</option>
            {environmentOptions.map((environment) => (
              <option key={environment} value={environment}>
                {environment}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => refresh()}>Обновить</button>
        <button onClick={handleCleanup} disabled={cleaning}>
          {cleaning ? "Очищаю..." : "Очистить зависшие"}
        </button>
      </div>

      <div className="approvalsMetrics">
        <article className="panel">
          <div className="panelTitle">Ожидают approval</div>
          <strong className="metricValue">{approvals.length}</strong>
          <p className="muted">Все pending approvals, видимые оператору по умолчанию.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Destructive / Dangerous</div>
          <strong className="metricValue">{approvals.filter((item) => ["DESTRUCTIVE", "DANGEROUS"].includes(item.risk_level)).length}</strong>
          <p className="muted">Approvals, которые требуют максимального внимания оператора.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Самый старый</div>
          <strong className="metricValue">{oldestMinutes}m</strong>
          <p className="muted">Возраст самого старого pending approval в очереди.</p>
        </article>
      </div>

      {activity ? <section className="panel"><div className="panelTitle">Последнее действие</div><p>{activity}</p></section> : null}

      <div className="approvalsGrid">
        <section className="panel approvalQueuePanel">
          <div className="panelTitle">Очередь approvals</div>
          <div className="approvalQueueList">
            {filteredApprovals.map((approval) => {
              const active = approval.id === selectedApproval?.id;
              const session = approval.session_id ? sessionMap.get(approval.session_id) : null;
              const taskState = isRecord(session?.task_state) ? session?.task_state : {};
              const activeTarget = describeActiveTarget(taskState);
              const presentation = presentApproval(approval);
              return (
                <button className={`approvalQueueRow ${active ? "active" : ""}`} key={approval.id} onClick={() => setSelectedApprovalId(approval.id)}>
                  <div>
                    <strong>{presentation.riskLabel}</strong>
                    <p>{presentation.title}</p>
                    <p>{activeTarget.label || presentation.target || approval.session_id || "target не найден"}</p>
                  </div>
                  <span className={`sessionBadge ${badgeTone(approval.risk_level)}`}>
                    {stringValue(taskState.workflow_kind) || "session"}
                  </span>
                </button>
              );
            })}
            {filteredApprovals.length === 0 ? <p className="muted">Pending approvals под текущие фильтры не найдены.</p> : null}
          </div>
        </section>

        <section className="approvalDetailStack">
          <section className="panel">
            <div className="panelTitle">Детали approval</div>
            {!selectedApproval ? <p className="muted">Выберите approval из очереди.</p> : null}
            {selectedApproval && selectedPresentation ? (
              <>
                {(() => {
                  const session = selectedApproval.session_id ? sessionMap.get(selectedApproval.session_id) : null;
                  const activeTarget = describeActiveTarget(isRecord(session?.task_state) ? session.task_state : null);
                  const projectHref = sessionProjectHref(session, projects);
                  const serverHref = sessionServerHref(session, servers);
                  return (
                    <>
                <div className="approvalDetailHeader">
                  <div>
                    <strong>{selectedPresentation.riskLabel}</strong>
                    <p>{selectedPresentation.reason}</p>
                    <div className="consoleMetaWrap">
                      {activeTarget.label ? <span className="sessionBadge ok">Окружение: {activeTarget.label}</span> : null}
                      {activeTarget.selectionRequired ? <span className="sessionBadge warn">Выберите окружение</span> : null}
                    </div>
                  </div>
                  {selectedApproval.session_id ? (
                    <Link className="linkButton" href={sessionChatHref(session)}>
                      Открыть сессию
                    </Link>
                  ) : null}
                </div>
                <div className="overviewGrid">
                  <div>
                    <span className="panelTitle">Сессия</span>
                    <p>{selectedApproval.session_id ? shortId(selectedApproval.session_id) : "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Tool</span>
                    <p>{selectedPresentation.tool}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Действие</span>
                    <p>{selectedPresentation.action}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Создано</span>
                    <p>{selectedApproval.created_at ? new Date(selectedApproval.created_at).toLocaleString() : "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Target</span>
                    <p>{selectedPresentation.target ?? "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Тип</span>
                    <p>{selectedPresentation.title}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Активное окружение</span>
                    <p>{activeTarget.label || (activeTarget.selectionRequired ? "Нужно выбрать" : "н/д")}</p>
                  </div>
                </div>
                {selectedPresentation.strongConfirmationPhrase ? (
                  <label>
                    Строгое подтверждение
                    <input
                      value={phrases[selectedApproval.id] ?? ""}
                      onChange={(event) => setPhrases((current) => ({ ...current, [selectedApproval.id]: event.target.value }))}
                      placeholder={selectedPresentation.strongConfirmationPhrase}
                    />
                  </label>
                ) : null}
                <pre className="shell approvalCommandPreview">{selectedPresentation.command || "Превью команды недоступно."}</pre>
                {selectedPresentation.diff ? (
                  <div className="commandPreview">
                    <div className="commandPreviewHeader">
                      <span>Планируемые изменения</span>
                    </div>
                    <pre className="shell approvalCommandPreview">{selectedPresentation.diff}</pre>
                  </div>
                ) : null}
                {selectedApproval.payload ? (
                  <details className="approvalTechnicalDetails">
                    <summary>Технический payload</summary>
                    <pre className="shell approvalPayloadPreview">{JSON.stringify(selectedApproval.payload, null, 2)}</pre>
                  </details>
                ) : null}
                  <div className="approvalActionsBar">
                    {selectedApproval.session_id ? (
                      <Link className="linkButton" href={sessionChatHref(session, buildSessionFollowupPrompt(session, "analyze_failure"))}>
                        Продолжить в чате
                      </Link>
                    ) : null}
                    {projectHref ? (
                      <Link className="linkButton" href={projectHref}>
                        Открыть проект
                      </Link>
                    ) : null}
                    {serverHref ? (
                      <Link className="linkButton" href={serverHref}>
                        Открыть сервер
                      </Link>
                    ) : null}
                    <button disabled={Boolean(running[selectedApproval.id])} onClick={() => handleDecision(selectedApproval, true)}>
                      {running[selectedApproval.id] ? "Выполняется..." : "Подтвердить"}
                    </button>
                  <button disabled={Boolean(running[selectedApproval.id])} onClick={() => handleDecision(selectedApproval, false)}>
                    Отклонить
                  </button>
                </div>
                    </>
                  );
                })()}
              </>
            ) : null}
          </section>

          <section className="panel">
            <div className="panelTitle">Контекст сессии</div>
            {selectedApproval?.session_id && sessionMap.get(selectedApproval.session_id) ? (
              <div className="sessionOverview">
                {(() => {
                  const taskState = sessionMap.get(selectedApproval.session_id)?.task_state as Record<string, unknown> | undefined;
                  const activeTarget = describeActiveTarget(taskState ?? null);
                  return (
                    <>
                <div className="overviewGrid">
                  <div>
                    <span className="panelTitle">Workflow</span>
                    <p>{stringValue(taskState?.workflow_title) || "Таймлайн операции"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Фаза</span>
                    <p>{stringValue(taskState?.current_phase) || "observe"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Target</span>
                    <p>{[stringValue(taskState?.target_host), stringValue(taskState?.target_path)].filter(Boolean).join(" · ") || "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Статус сессии</span>
                    <p>{sessionMap.get(selectedApproval.session_id)?.status ?? "активна"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Активное окружение</span>
                    <p>{activeTarget.label || (activeTarget.selectionRequired ? "Нужно выбрать" : "н/д")}</p>
                  </div>
                </div>
                <pre className="shell sessionStateBlock">{JSON.stringify(sessionMap.get(selectedApproval.session_id)?.task_state ?? {}, null, 2)}</pre>
                    </>
                  );
                })()}
              </div>
            ) : (
              <p className="muted">Для этого approval не найден связанный контекст сессии.</p>
            )}
          </section>
        </section>
      </div>
    </section>
  );
}

function shortId(value: string) {
  return `${value.slice(0, 8)}...${value.slice(-4)}`;
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badgeTone(value: string) {
  if (/READ_ONLY/.test(value)) return "ok";
  if (/WRITE|CREATE|INSTALL|DEPLOY/.test(value)) return "warn";
  if (/DESTRUCTIVE|DANGEROUS/.test(value)) return "danger";
  return "muted";
}
