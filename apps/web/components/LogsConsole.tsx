"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { fetchProjects, fetchServers, fetchSessionSnapshot, fetchSessions, type CommandRunRecord, type ProjectInventoryRecord, type ServerInventoryRecord, type SessionRecord } from "../lib/api";
import { describeActiveTarget } from "../lib/activeTarget";
import { presentCommandRun } from "../lib/commandPresentation";
import { buildSessionFollowupPrompt, sessionChatHref, sessionProjectHref, sessionServerHref } from "../lib/sessionNavigation";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";
const SESSION_QUERY_PARAM = "session";

type SessionLogDetail = {
  session: SessionRecord | null;
  commands: CommandRunRecord[];
};

export function LogsConsole() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [projects, setProjects] = useState<ProjectInventoryRecord[]>([]);
  const [servers, setServers] = useState<ServerInventoryRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [detail, setDetail] = useState<SessionLogDetail | null>(null);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [riskFilter, setRiskFilter] = useState("all");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const fromUrl = new URL(window.location.href).searchParams.get(SESSION_QUERY_PARAM);
    if (fromUrl) setSelectedSessionId(fromUrl);
    refresh(fromUrl ?? "").catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!selectedSessionId) return;
    const url = new URL(window.location.href);
    url.searchParams.set(SESSION_QUERY_PARAM, selectedSessionId);
    window.history.replaceState({}, "", url);
    loadDetail(selectedSessionId).catch(() => undefined);
  }, [selectedSessionId]);

  const filteredCommands = useMemo(() => {
    const commands = detail?.commands ?? [];
    const activeTarget = describeActiveTarget(isRecord(detail?.session?.task_state) ? detail?.session?.task_state : null);
    return commands.filter((command) => {
      const haystack = [command.tool_name, command.command, command.stdout ?? "", command.stderr ?? "", command.status, command.risk_level, activeTarget.label, activeTarget.environment].join(" ").toLowerCase();
      if (statusFilter !== "all" && command.status !== statusFilter) return false;
      if (riskFilter !== "all" && command.risk_level !== riskFilter) return false;
      if (query.trim() && !haystack.includes(query.trim().toLowerCase())) return false;
      return true;
    });
  }, [detail?.commands, query, riskFilter, statusFilter]);

  const selectedCommand = filteredCommands[selectedCommandIndex] ?? filteredCommands[0] ?? null;
  const selectedPresentation = useMemo(() => (selectedCommand ? presentCommandRun(selectedCommand) : null), [selectedCommand]);

  const metrics = useMemo(() => {
    const commands = detail?.commands ?? [];
    const activeTarget = describeActiveTarget(isRecord(detail?.session?.task_state) ? detail?.session?.task_state : null);
    return {
      total: commands.length,
      failures: commands.filter((command) => ["failed", "timed_out", "error"].includes(command.status)).length,
      withStderr: commands.filter((command) => Boolean(command.stderr?.trim())).length,
      environment: activeTarget.environment || activeTarget.name || ""
    };
  }, [detail?.commands]);

  async function refresh(preferredSessionId = selectedSessionId) {
    const [sessionRows, projectRows, serverRows] = await Promise.all([
      fetchSessions(DEFAULT_USER_ID),
      fetchProjects(DEFAULT_USER_ID),
      fetchServers(DEFAULT_USER_ID)
    ]);
    setSessions(sessionRows);
    setProjects(projectRows);
    setServers(serverRows);
    const nextId = preferredSessionId || sessionRows.find((session) => hasLogLikeStatus(session))?.id || sessionRows[0]?.id || "";
    if (nextId) {
      setSelectedSessionId((current) => current || nextId);
      await loadDetail(nextId);
    }
  }

  async function loadDetail(sessionId: string) {
    if (!sessionId) return;
    setLoading(true);
    try {
      const snapshot = await fetchSessionSnapshot(sessionId);
      setDetail({
        session: snapshot?.session ?? null,
        commands: snapshot?.commands ?? []
      });
      setSelectedCommandIndex(0);
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="logsConsole">
      <div className="approvalsToolbar">
        <label>
          Поиск по выводу
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="stderr, команда, tool, вывод" />
        </label>
        <label>
          Статус
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="queued">В очереди</option>
            <option value="running">Выполняется</option>
            <option value="succeeded">Успешно</option>
            <option value="failed">Ошибка</option>
            <option value="timed_out">Таймаут</option>
            <option value="rejected">Отклонено</option>
          </select>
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
          </select>
        </label>
        <label>
          Сессия
          <select value={selectedSessionId} onChange={(event) => setSelectedSessionId(event.target.value)}>
            <option value="">Выберите сессию</option>
            {sessions.map((session) => (
              <option key={session.id} value={session.id}>
                {[shortId(session.id), describeActiveTarget(isRecord(session.task_state) ? session.task_state : null).environment].filter(Boolean).join(" · ")}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => refresh(selectedSessionId)}>Обновить</button>
      </div>

      <div className="approvalsMetrics">
        <article className="panel">
          <div className="panelTitle">Запуски команд</div>
          <strong className="metricValue">{metrics.total}</strong>
          <p className="muted">Последние запуски команд из snapshot выбранной сессии.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Ошибки</div>
          <strong className="metricValue">{metrics.failures}</strong>
          <p className="muted">Запуски со статусом failed, timed out или error.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">stderr Present</div>
          <strong className="metricValue">{metrics.withStderr}</strong>
          <p className="muted">Запуски с непустым stderr, требующие внимания оператора.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Окружение</div>
          <strong className="metricValue">{metrics.environment || "н/д"}</strong>
          <p className="muted">Активное окружение, связанное с выбранной сессией.</p>
        </article>
      </div>

      <div className="logsGrid">
        <section className="panel logsListPanel">
          <div className="panelTitle">Запуски команд</div>
          <div className="logCommandList">
            {filteredCommands.map((command, index) => {
              const presentation = presentCommandRun(command);
              const activeTarget = describeActiveTarget(isRecord(detail?.session?.task_state) ? detail?.session?.task_state : null);
              return (
              <button className={`logCommandRow ${selectedCommand === command ? "active" : ""}`} key={`${command.tool_name}-${command.started_at ?? index}`} onClick={() => setSelectedCommandIndex(index)}>
                <div>
                  <strong>{presentation.title}</strong>
                  <p>{activeTarget.label || presentation.target || compact(command.command, 120)}</p>
                  {presentation.primarySignal ? <p>{compact(presentation.primarySignal, 120)}</p> : null}
                </div>
                <span className={`sessionBadge ${badgeTone(command.status)}`}>{presentation.statusLabel}</span>
              </button>
              );
            })}
            {filteredCommands.length === 0 ? <p className="muted">{loading ? "Загружаю запуски команд..." : "Под текущие фильтры запусков команд нет."}</p> : null}
          </div>
        </section>

        <section className="logDetailStack">
          <section className="panel">
            <div className="panelTitle">Обзор запуска</div>
            {!selectedCommand ? <p className="muted">Выберите запуск команды, чтобы посмотреть stdout и stderr.</p> : null}
            {selectedCommand && selectedPresentation ? (
              <>
                {(() => {
                  const activeTarget = describeActiveTarget(isRecord(detail?.session?.task_state) ? detail?.session?.task_state : null);
                  const projectHref = sessionProjectHref(detail?.session, projects);
                  const serverHref = sessionServerHref(detail?.session, servers);
                  return (
                    <>
                  <div className="overviewHeader">
                    <div>
                      <strong>{selectedPresentation.title}</strong>
                      <p>{selectedPresentation.summary}</p>
                    <div className="consoleMetaWrap">
                      {activeTarget.label ? <span className="sessionBadge ok">Окружение: {activeTarget.label}</span> : null}
                      {activeTarget.selectionRequired ? <span className="sessionBadge warn">Выберите окружение</span> : null}
                    </div>
                  </div>
                  {selectedSessionId ? (
                    <Link className="linkButton" href={sessionChatHref(detail?.session ?? null)}>
                      Открыть сессию
                    </Link>
                  ) : null}
                </div>
                <div className="overviewGrid">
                  <div>
                    <span className="panelTitle">Старт</span>
                    <p>{selectedCommand.started_at ? new Date(selectedCommand.started_at).toLocaleString() : "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Финиш</span>
                    <p>{selectedCommand.finished_at ? new Date(selectedCommand.finished_at).toLocaleString() : "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Exit code</span>
                    <p>{selectedCommand.exit_code ?? "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Сессия</span>
                    <p>{selectedSessionId ? shortId(selectedSessionId) : "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Target</span>
                    <p>{selectedPresentation.target ?? "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Риск</span>
                    <p>{selectedCommand.risk_level}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Активное окружение</span>
                    <p>{activeTarget.label || (activeTarget.selectionRequired ? "Нужно выбрать" : "н/д")}</p>
                  </div>
                </div>
                {selectedPresentation.primarySignal ? (
                  <section className="logSignalCallout">
                    <div className="panelTitle">На что смотреть первым</div>
                    <p>{selectedPresentation.primarySignal}</p>
                  </section>
                ) : null}
                <pre className="shell approvalCommandPreview">{selectedCommand.command}</pre>
                <div className="approvalActionsBar">
                  {selectedSessionId ? (
                    <>
                      <Link className="linkButton" href={sessionChatHref(detail?.session ?? null, buildSessionFollowupPrompt(detail?.session ?? null, "analyze_failure"))}>
                        Разобрать ошибку
                      </Link>
                      <Link className="linkButton" href={sessionChatHref(detail?.session ?? null, buildSessionFollowupPrompt(detail?.session ?? null, "verify_again"))}>
                        Проверить снова
                      </Link>
                    </>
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
                </div>
                    </>
                  );
                })()}
              </>
            ) : null}
          </section>

          <section className="detailColumns">
            <section className="panel">
              <div className="panelTitle">stdout</div>
              <pre className="shell logOutputBlock">{selectedCommand?.stdout?.trim() || "$ stdout не захвачен"}</pre>
            </section>
            <section className="panel">
              <div className="panelTitle">stderr</div>
              <pre className={`shell logOutputBlock ${selectedCommand?.stderr?.trim() ? "commandError" : ""}`}>{selectedCommand?.stderr?.trim() || "$ stderr не захвачен"}</pre>
            </section>
          </section>

          <section className="panel">
            <div className="panelTitle">Task state сессии</div>
            <pre className="shell sessionStateBlock">{JSON.stringify(detail?.session?.task_state ?? {}, null, 2)}</pre>
          </section>
        </section>
      </div>
    </section>
  );
}

function hasLogLikeStatus(session: SessionRecord) {
  const taskState = isRecord(session.task_state) ? session.task_state : {};
  const status = stringValue(taskState.last_tool_status) || session.status || "";
  return ["queued", "running", "succeeded", "failed", "timed_out", "rejected"].some((item) => status.includes(item));
}

function compact(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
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

function badgeTone(status: string) {
  if (/succeeded|done|ok/.test(status)) return "ok";
  if (/failed|timed_out|error|rejected/.test(status)) return "danger";
  if (/queued|running|approval/.test(status)) return "warn";
  return "muted";
}
