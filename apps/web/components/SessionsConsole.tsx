"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  type ApprovalRequest,
  type CommandRunRecord,
  cleanupApprovals,
  fetchApprovals,
  fetchSessionApprovals,
  fetchSessionMemory,
  fetchSessionMessages,
  fetchSessionSnapshot,
  fetchSessions,
  type MemoryItem,
  type SessionMessage,
  type SessionRecord
} from "../lib/api";
import { describeActiveTarget } from "../lib/activeTarget";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";
const SESSION_QUERY_PARAM = "session";
const SESSION_META_STORAGE_KEY = "devops-agent.sessionMeta.v1";
const SESSION_MESSAGES_PREFIX = "devops-agent.sessionMessages.";
const ALL_FOLDERS = "all";
const UNGROUPED_FOLDER = "__ungrouped__";

type SessionDetail = {
  session: SessionRecord | null;
  messages: SessionMessage[];
  commands: CommandRunRecord[];
  approvals: ApprovalRequest[];
  memories: MemoryItem[];
};

type SessionMeta = {
  title?: string;
  projectFolder?: string;
  updatedAt?: string;
};

type SessionMetaMap = Record<string, SessionMeta>;

export function SessionsConsole() {
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState("");
  const [selectedSessionIds, setSelectedSessionIds] = useState<string[]>([]);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [globalApprovals, setGlobalApprovals] = useState<ApprovalRequest[]>([]);
  const [sessionMeta, setSessionMeta] = useState<SessionMetaMap>({});
  const [query, setQuery] = useState("");
  const [workflowFilter, setWorkflowFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [folderFilter, setFolderFilter] = useState(ALL_FOLDERS);
  const [bulkFolderName, setBulkFolderName] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [folderDraft, setFolderDraft] = useState("");
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  useEffect(() => {
    setSessionMeta(readSessionMeta());
    const fromUrl = new URL(window.location.href).searchParams.get(SESSION_QUERY_PARAM);
    if (fromUrl) setSelectedSessionId(fromUrl);
    refreshAll(fromUrl ?? "").catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!selectedSessionId) return;
    const url = new URL(window.location.href);
    url.searchParams.set(SESSION_QUERY_PARAM, selectedSessionId);
    window.history.replaceState({}, "", url);
    loadDetail(selectedSessionId).catch(() => undefined);
  }, [selectedSessionId]);

  useEffect(() => {
    if (!detail?.session) return;
    const meta = sessionMeta[detail.session.id];
    setRenameDraft(displaySessionTitle(detail.session, meta, detail.messages));
    setFolderDraft(projectFolderName(detail.session, meta) === "Без папки" ? "" : projectFolderName(detail.session, meta));
  }, [detail, sessionMeta]);

  const folderOptions = useMemo(() => {
    const names = new Set<string>();
    sessions.forEach((session) => names.add(projectFolderName(session, sessionMeta[session.id])));
    return Array.from(names).sort((first, second) => first.localeCompare(second, "ru"));
  }, [sessionMeta, sessions]);

  const filteredSessions = useMemo(() => {
    return sessions.filter((session) => {
      const taskState = isRecord(session.task_state) ? session.task_state : {};
      const workflow = stringValue(taskState.workflow_kind) || "execution";
      const status = stringValue(taskState.last_tool_status) || session.status || "unknown";
      const folderName = projectFolderName(session, sessionMeta[session.id]);
      const haystack = [
        session.id,
        displaySessionTitle(session, sessionMeta[session.id]),
        folderName,
        session.title ?? "",
        workflow,
        status,
        stringValue(taskState.target_host),
        stringValue(taskState.target_path),
        stringValue(taskState.last_user_intent)
      ]
        .join(" ")
        .toLowerCase();
      if (workflowFilter !== "all" && workflow !== workflowFilter) return false;
      if (statusFilter !== "all" && !status.includes(statusFilter)) return false;
      if (folderFilter !== ALL_FOLDERS && folderKey(folderName) !== folderFilter) return false;
      if (query.trim() && !haystack.includes(query.trim().toLowerCase())) return false;
      return true;
    });
  }, [folderFilter, query, sessionMeta, sessions, statusFilter, workflowFilter]);

  const groupedSessions = useMemo(() => {
    const groups = new Map<string, SessionRecord[]>();
    filteredSessions.forEach((session) => {
      const folder = projectFolderName(session, sessionMeta[session.id]);
      groups.set(folder, [...(groups.get(folder) ?? []), session]);
    });
    return Array.from(groups.entries()).sort(([first], [second]) => first.localeCompare(second, "ru"));
  }, [filteredSessions, sessionMeta]);

  const selectedSummary = useMemo(() => {
    const taskState = isRecord(detail?.session?.task_state) ? detail?.session?.task_state : {};
    const activeTarget = describeActiveTarget(taskState);
    return {
      title: detail?.session ? displaySessionTitle(detail.session, sessionMeta[detail.session.id], detail.messages) : "",
      folder: detail?.session ? projectFolderName(detail.session, sessionMeta[detail.session.id]) : "Без папки",
      workflow: stringValue(taskState.workflow_title) || "Таймлайн операции",
      phase: stringValue(taskState.current_phase) || "observe",
      target: [stringValue(taskState.target_host), stringValue(taskState.target_path)].filter(Boolean).join(" · "),
      status: stringValue(taskState.last_tool_status) || detail?.session?.status || "неизвестно",
      activeTarget
    };
  }, [detail, sessionMeta]);

  async function refreshAll(preferredSessionId = selectedSessionId) {
    const [sessionRows, approvalRows] = await Promise.all([fetchSessions(DEFAULT_USER_ID), fetchApprovals()]);
    setSessions(sessionRows);
    setGlobalApprovals(approvalRows);
    updateSessionMeta((current) => ensureSessionTitles(current, sessionRows));
    const nextId = preferredSessionId || sessionRows[0]?.id || "";
    if (nextId) {
      setSelectedSessionId((current) => current || nextId);
      await loadDetail(nextId);
    }
  }

  async function loadDetail(sessionId: string) {
    if (!sessionId) return;
    setLoadingDetail(true);
    try {
      const [snapshot, approvals, memories] = await Promise.all([
        fetchSessionSnapshot(sessionId),
        fetchSessionApprovals(sessionId),
        fetchSessionMemory(sessionId, DEFAULT_USER_ID)
      ]);
      const messages = snapshot?.messages?.length ? snapshot.messages : await fetchSessionMessages(sessionId);
      const session = snapshot?.session ?? null;
      setDetail({
        session,
        messages,
        commands: snapshot?.commands ?? [],
        approvals,
        memories
      });
      if (session) {
        updateSessionMeta((current) => ensureSessionTitles(current, [session], { [session.id]: messages }));
      }
    } finally {
      setLoadingDetail(false);
    }
  }

  async function cleanupStaleApprovals() {
    setCleaning(true);
    try {
      await cleanupApprovals({ userId: DEFAULT_USER_ID, excludeSessionId: selectedSessionId || undefined, olderThanMinutes: 5 });
      await refreshAll(selectedSessionId);
    } finally {
      setCleaning(false);
    }
  }

  function updateSessionMeta(updater: (current: SessionMetaMap) => SessionMetaMap) {
    setSessionMeta((current) => {
      const next = updater(current);
      writeSessionMeta(next);
      return next;
    });
  }

  function toggleSelected(sessionId: string) {
    setSelectedSessionIds((current) => (current.includes(sessionId) ? current.filter((id) => id !== sessionId) : [...current, sessionId]));
  }

  function assignSelectedToFolder() {
    const folder = normalizeFolderName(bulkFolderName);
    if (!folder || selectedSessionIds.length === 0) return;
    updateSessionMeta((current) => {
      const next = { ...current };
      selectedSessionIds.forEach((sessionId) => {
        next[sessionId] = { ...next[sessionId], projectFolder: folder, updatedAt: new Date().toISOString() };
      });
      return next;
    });
    setFolderFilter(folderKey(folder));
    setBulkFolderName("");
    setSelectedSessionIds([]);
  }

  function saveSelectedSessionMeta() {
    if (!detail?.session) return;
    const title = compactTitle(renameDraft, 80);
    const folder = normalizeFolderName(folderDraft);
    updateSessionMeta((current) => ({
      ...current,
      [detail.session!.id]: {
        ...current[detail.session!.id],
        title: title || undefined,
        projectFolder: folder || undefined,
        updatedAt: new Date().toISOString()
      }
    }));
  }

  function clearSelectedSessionFolder() {
    if (!detail?.session) return;
    updateSessionMeta((current) => ({
      ...current,
      [detail.session!.id]: { ...current[detail.session!.id], projectFolder: undefined, updatedAt: new Date().toISOString() }
    }));
    setFolderDraft("");
  }

  return (
    <section className="sessionsConsole">
      <div className="sessionsToolbar">
        <label>
          Поиск
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="название, папка, host, workflow, id" />
        </label>
        <label>
          Workflow
          <select value={workflowFilter} onChange={(event) => setWorkflowFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="gitlab">GitLab</option>
            <option value="docker_app">Docker app</option>
            <option value="ssh_audit">SSH-аудит</option>
            <option value="filesystem">Файловая система</option>
            <option value="deployment">Деплой</option>
            <option value="execution">Выполнение</option>
          </select>
        </label>
        <label>
          Папка проекта
          <select value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)}>
            <option value={ALL_FOLDERS}>Все папки</option>
            {folderOptions.map((folder) => (
              <option value={folderKey(folder)} key={folder}>
                {folder}
              </option>
            ))}
          </select>
        </label>
        <label>
          Статус
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="approval">Подтверждение</option>
            <option value="queued">В очереди</option>
            <option value="running">Выполняется</option>
            <option value="succeeded">Успешно</option>
            <option value="failed">Ошибка</option>
            <option value="rejected">Отклонено</option>
          </select>
        </label>
        <button onClick={() => refreshAll(selectedSessionId)}>Обновить</button>
        <button onClick={cleanupStaleApprovals} disabled={cleaning}>
          {cleaning ? "Очищаю..." : "Очистить approvals"}
        </button>
      </div>

      <div className="sessionsMetrics">
        <article className="panel">
          <div className="panelTitle">Сессии</div>
          <strong className="metricValue">{sessions.length}</strong>
          <p className="muted">Сессии, отслеживаемые оператором по умолчанию.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Папки проектов</div>
          <strong className="metricValue">{folderOptions.length}</strong>
          <p className="muted">Ручные и backend project_id группы для навигации.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Выбрано</div>
          <strong className="metricValue">{selectedSessionIds.length}</strong>
          <p className="muted">Отмеченные сессии можно объединить в одну папку проекта.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Pending approvals</div>
          <strong className="metricValue">{globalApprovals.length}</strong>
          <p className="muted">Pending approvals по всем сессиям.</p>
        </article>
      </div>

      <div className="sessionsGrid">
        <section className="panel sessionListPanel">
          <div className="panelHeaderLine">
            <div>
              <div className="panelTitle">Сессии по папкам</div>
              <p className="muted">Имя берется из контекста чата, а не из UUID.</p>
            </div>
            <span className="sessionBadge muted">{filteredSessions.length}</span>
          </div>

          <div className="sessionBulkPanel">
            <input value={bulkFolderName} onChange={(event) => setBulkFolderName(event.target.value)} placeholder="Папка проекта, например GitLab Lab" />
            <button onClick={assignSelectedToFolder} disabled={!selectedSessionIds.length || !bulkFolderName.trim()}>
              Объединить
            </button>
          </div>

          <div className="sessionList">
            {groupedSessions.map(([folder, rows]) => (
              <section className="sessionFolder" key={folder}>
                <header className="sessionFolderHeader">
                  <strong>{folder}</strong>
                  <span>{rows.length}</span>
                </header>
                <div className="sessionFolderBody">
                  {rows.map((session) => {
                    const taskState = isRecord(session.task_state) ? session.task_state : {};
                    const activeTarget = describeActiveTarget(taskState);
                    const active = session.id === selectedSessionId;
                    const selected = selectedSessionIds.includes(session.id);
                    const title = displaySessionTitle(session, sessionMeta[session.id]);
                    return (
                      <article className={`sessionRowShell ${active ? "active" : ""}`} key={session.id}>
                        <label className="sessionRowSelect" title="Выбрать для объединения в папку">
                          <input type="checkbox" checked={selected} onChange={() => toggleSelected(session.id)} />
                        </label>
                        <button className="sessionRowButton" onClick={() => setSelectedSessionId(session.id)}>
                          <div>
                            <strong>{title}</strong>
                            <p>{stringValue(taskState.workflow_title) || stringValue(taskState.last_user_intent) || "Контекст чата"}</p>
                            {activeTarget.label ? <p>{activeTarget.label}</p> : null}
                          </div>
                          <span className={`sessionBadge ${badgeTone(stringValue(taskState.last_tool_status) || session.status || "unknown")}`}>
                            {stringValue(taskState.last_tool_status) || session.status || "неизвестно"}
                          </span>
                        </button>
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
            {filteredSessions.length === 0 ? <p className="muted">Под текущие фильтры сессий нет.</p> : null}
          </div>
        </section>

        <section className="sessionDetailStack">
          <section className="panel">
            <div className="panelTitle">Название и папка</div>
            {!detail?.session ? <p className="muted">{loadingDetail ? "Загружаю детали сессии..." : "Выберите сессию для просмотра."}</p> : null}
            {detail?.session ? (
              <div className="sessionNamingPanel">
                <label>
                  Название по контексту
                  <input value={renameDraft} onChange={(event) => setRenameDraft(event.target.value)} placeholder="Например: Аудит Docker на test сервере" />
                </label>
                <label>
                  Папка проекта
                  <input value={folderDraft} onChange={(event) => setFolderDraft(event.target.value)} list="session-folder-options" placeholder="Например: GitLab Lab" />
                  <datalist id="session-folder-options">
                    {folderOptions.filter((folder) => folder !== "Без папки").map((folder) => (
                      <option value={folder} key={folder} />
                    ))}
                  </datalist>
                </label>
                <div className="approvalActionsBar">
                  <button onClick={saveSelectedSessionMeta}>Сохранить</button>
                  <button onClick={clearSelectedSessionFolder}>Убрать из папки</button>
                </div>
              </div>
            ) : null}
          </section>

          <section className="panel">
            <div className="panelTitle">Обзор сессии</div>
            {detail?.session ? (
              <div className="sessionOverview">
                <div className="overviewHeader">
                  <div>
                    <strong>{selectedSummary.title}</strong>
                    <p>{selectedSummary.workflow}</p>
                    <div className="consoleMetaWrap">
                      <span className="sessionBadge muted">id: {shortId(detail.session.id)}</span>
                      <span className="sessionBadge ok">Папка: {selectedSummary.folder}</span>
                      {selectedSummary.activeTarget.label ? <span className="sessionBadge ok">Окружение: {selectedSummary.activeTarget.label}</span> : null}
                      {selectedSummary.activeTarget.selectionRequired ? <span className="sessionBadge warn">Выберите окружение</span> : null}
                    </div>
                  </div>
                  <Link className="linkButton" href={`/chat?session=${detail.session.id}`}>
                    Открыть в чате
                  </Link>
                </div>
                <div className="overviewGrid">
                  <div>
                    <span className="panelTitle">Фаза</span>
                    <p>{selectedSummary.phase}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Статус</span>
                    <p>{selectedSummary.status}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Target</span>
                    <p>{selectedSummary.target || "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Активное окружение</span>
                    <p>{selectedSummary.activeTarget.label || (selectedSummary.activeTarget.selectionRequired ? "Нужно выбрать" : "н/д")}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Обновлено</span>
                    <p>{detail.session.updated_at ? new Date(detail.session.updated_at).toLocaleString() : "н/д"}</p>
                  </div>
                </div>
                {detail.session.task_state ? <pre className="shell sessionStateBlock">{JSON.stringify(detail.session.task_state, null, 2)}</pre> : null}
              </div>
            ) : null}
          </section>

          <section className="detailColumns">
            <section className="panel">
              <div className="panelTitle">Pending approvals в сессии</div>
              {detail?.approvals?.length ? (
                <div className="approvalListCompact">
                  {detail.approvals.map((approval) => (
                    <article className="approvalCompact" key={approval.id}>
                      <header>
                        <strong>{approval.risk_level}</strong>
                        <span>{approval.status}</span>
                      </header>
                      <p>{approval.reason}</p>
                      {approval.command ? <pre className="shell">{compact(approval.command, 220)}</pre> : null}
                    </article>
                  ))}
                </div>
              ) : (
                <p className="muted">В этой сессии нет pending approvals.</p>
              )}
            </section>

            <section className="panel">
              <div className="panelTitle">Сохраненная память</div>
              {detail?.memories?.length ? (
                <div className="memoryList">
                  {detail.memories.slice(0, 8).map((memory, index) => (
                    <article className="memoryItem" key={`${memory.kind}-${index}`}>
                      <header>
                        <strong>{memory.kind}</strong>
                        <span>{memory.scope}</span>
                      </header>
                      <pre className="shell">{compact(memory.content, 260)}</pre>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="muted">Memory items для этой сессии пока не сохранены.</p>
              )}
            </section>
          </section>

          <section className="panel">
            <div className="panelTitle">Запуски команд</div>
            {detail?.commands?.length ? (
              <div className="commandTable">
                {detail.commands.map((command, index) => (
                  <article className="commandRow" key={`${command.tool_name}-${command.started_at ?? index}`}>
                    <div className="commandMeta">
                      <strong>{command.tool_name}</strong>
                      <span className={`sessionBadge ${badgeTone(command.status)}`}>{command.status}</span>
                      <span>{command.risk_level}</span>
                      {command.started_at ? <span>{new Date(command.started_at).toLocaleString()}</span> : null}
                    </div>
                    <pre className="shell">{compact(command.command, 320)}</pre>
                    {command.stdout ? <pre className="shell">{compact(command.stdout, 260)}</pre> : null}
                    {command.stderr ? <pre className="shell commandError">{compact(command.stderr, 260)}</pre> : null}
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted">Для этой сессии запусков команд нет.</p>
            )}
          </section>

          <section className="panel">
            <div className="panelTitle">Последние сообщения</div>
            {detail?.messages?.length ? (
              <div className="sessionMessages">
                {detail.messages.slice(-12).map((message, index) => (
                  <article className={`sessionMessage ${message.role}`} key={`${message.role}-${index}`}>
                    <strong>{message.role}</strong>
                    <pre className="shell">{compact(message.content, 900)}</pre>
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted">Для этой сессии сообщений нет.</p>
            )}
          </section>
        </section>
      </div>
    </section>
  );
}

function ensureSessionTitles(current: SessionMetaMap, sessions: SessionRecord[], messageMap: Record<string, SessionMessage[]> = {}) {
  const next = { ...current };
  sessions.forEach((session) => {
    const existing = next[session.id];
    if (existing?.title) return;
    const title = deriveContextTitle(session, messageMap[session.id] ?? readLocalSessionMessages(session.id));
    if (title) next[session.id] = { ...existing, title, updatedAt: new Date().toISOString() };
  });
  return next;
}

function displaySessionTitle(session: SessionRecord, meta?: SessionMeta, messages?: SessionMessage[]) {
  return meta?.title || deriveContextTitle(session, messages) || `Сессия ${shortId(session.id)}`;
}

function deriveContextTitle(session: SessionRecord, messages: SessionMessage[] = []) {
  const title = stringValue(session.title);
  if (title && !looksLikeGeneratedTitle(title)) return compactTitle(title, 80);
  const firstUserMessage = messages.find((message) => message.role === "user" && stringValue(message.content))?.content;
  if (firstUserMessage) return compactTitle(cleanChatText(firstUserMessage), 80);
  const taskState = isRecord(session.task_state) ? session.task_state : {};
  const intent = stringValue(taskState.last_user_intent);
  if (intent) return compactTitle(intent, 80);
  const workflowTitle = stringValue(taskState.workflow_title);
  if (workflowTitle && workflowTitle !== "Таймлайн операции") return compactTitle(workflowTitle, 80);
  const target = [stringValue(taskState.target_host), stringValue(taskState.target_path)].filter(Boolean).join(" · ");
  const workflow = stringValue(taskState.workflow_kind);
  return target ? compactTitle(`${workflow || "Задача"} · ${target}`, 80) : "";
}

function projectFolderName(session: SessionRecord, meta?: SessionMeta) {
  if (meta?.projectFolder) return meta.projectFolder;
  if (session.project_id) return `Проект ${shortId(session.project_id)}`;
  return "Без папки";
}

function folderKey(folder: string) {
  return folder === "Без папки" ? UNGROUPED_FOLDER : folder;
}

function normalizeFolderName(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

function readLocalSessionMessages(sessionId: string): SessionMessage[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(`${SESSION_MESSAGES_PREFIX}${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((message): message is SessionMessage => isRecord(message) && typeof message.role === "string" && typeof message.content === "string");
  } catch {
    return [];
  }
}

function readSessionMeta(): SessionMetaMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SESSION_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? (parsed as SessionMetaMap) : {};
  } catch {
    return {};
  }
}

function writeSessionMeta(meta: SessionMetaMap) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SESSION_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Navigation metadata is local convenience state; backend records remain untouched.
  }
}

function cleanChatText(value: string) {
  return value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function compactTitle(value: string, limit: number) {
  const cleaned = cleanChatText(value);
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1).trim()}…` : cleaned;
}

function looksLikeGeneratedTitle(value: string) {
  const normalized = value.trim();
  return /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(normalized) || /^session[-_\s]?[0-9a-f-]{8,}$/i.test(normalized);
}

function compact(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
}

function shortId(value: string) {
  return value.length > 14 ? `${value.slice(0, 8)}...${value.slice(-4)}` : value;
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badgeTone(status: string) {
  if (/succeeded|done|ok/.test(status)) return "ok";
  if (/failed|timed_out|rejected|expired|error/.test(status)) return "danger";
  if (/running|queued|approval/.test(status)) return "warn";
  return "muted";
}
