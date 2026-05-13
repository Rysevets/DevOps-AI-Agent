"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { deleteServerSudoPassword, fetchProjects, fetchServerSecretStatus, fetchServers, saveServer, saveServerSudoPassword, type ProjectInventoryRecord, type ServerInventoryRecord } from "../lib/api";
import { describeActiveTarget } from "../lib/activeTarget";
import { buildServerPlaybooks } from "../lib/actionCenter";
import { resolveLinkedProjectForServer } from "../lib/inventoryLinks";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";
const SERVER_QUERY_PARAM = "server";

export function ServersConsole() {
  const [servers, setServers] = useState<ServerInventoryRecord[]>([]);
  const [projects, setProjects] = useState<ProjectInventoryRecord[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [activity, setActivity] = useState("");
  const [saving, setSaving] = useState(false);
  const [sudoPassword, setSudoPassword] = useState("");
  const [sudoSecretStatus, setSudoSecretStatus] = useState<{ configured: boolean; updatedAt?: string | null; warning?: string | null }>({ configured: false });
  const [savingSecret, setSavingSecret] = useState(false);
  const [draft, setDraft] = useState({ name: "", host: "", port: "22", username: "", authType: "ssh_key", sshCommand: "", tags: "", projectId: "" });

  useEffect(() => {
    const fromUrl = new URL(window.location.href).searchParams.get(SERVER_QUERY_PARAM);
    if (fromUrl) setSelectedKey(fromUrl);
    refresh(fromUrl ?? "").catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!selectedKey) return;
    const url = new URL(window.location.href);
    url.searchParams.set(SERVER_QUERY_PARAM, selectedKey);
    window.history.replaceState({}, "", url);
  }, [selectedKey]);

  const filteredServers = useMemo(() => {
    return servers.filter((server) => {
      const haystack = [
        server.name,
        server.host,
        server.username ?? "",
        String(server.port),
        server.source,
        server.latest_command_status ?? "",
        server.last_audit_status ?? "",
        ...(server.tags ?? [])
      ]
        .join(" ")
        .toLowerCase();
      if (sourceFilter !== "all" && server.source !== sourceFilter) return false;
      if (statusFilter !== "all" && !String(server.last_audit_status ?? server.latest_command_status ?? "").includes(statusFilter)) return false;
      if (query.trim() && !haystack.includes(query.trim().toLowerCase())) return false;
      return true;
    });
  }, [query, servers, sourceFilter, statusFilter]);

  const selectedServer = useMemo(() => {
    return filteredServers.find((server) => serverIdentity(server) === selectedKey) ?? filteredServers[0] ?? null;
  }, [filteredServers, selectedKey]);

  const linkedProject = useMemo(() => resolveLinkedProjectForServer(selectedServer, projects), [projects, selectedServer]);
  const selectedServerActiveTarget = useMemo(() => describeActiveTarget(selectedServer?.last_task_state ?? null), [selectedServer]);
  const serverPlaybooks = useMemo(() => {
    if (!selectedServer) return [];
    return buildServerPlaybooks(selectedServer, linkedProject, {
      environment: selectedServerActiveTarget.environment,
      host: selectedServerActiveTarget.host,
      path: selectedServerActiveTarget.path
    });
  }, [linkedProject, selectedServer, selectedServerActiveTarget.environment, selectedServerActiveTarget.host, selectedServerActiveTarget.path]);

  useEffect(() => {
    if (!selectedServer) return;
    setDraft({
      name: selectedServer.name,
      host: selectedServer.host,
      port: String(selectedServer.port),
      username: selectedServer.username ?? "",
      authType: selectedServer.auth_type ?? "ssh_key",
      sshCommand: selectedServer.ssh_command ?? serverSshCommand(selectedServer),
      tags: (selectedServer.tags ?? []).join(", "),
      projectId: selectedServer.project_id ?? ""
    });
    setSudoPassword("");
    fetchServerSecretStatus(DEFAULT_USER_ID, serverLabel(selectedServer))
      .then((status) => setSudoSecretStatus({ configured: status.sudoPasswordConfigured, updatedAt: status.updatedAt, warning: status.warning ?? null }))
      .catch(() => setSudoSecretStatus({ configured: false }));
  }, [selectedServer?.id, selectedServer?.host, selectedServer?.port, selectedServer?.username, selectedServer?.name, selectedServer?.project_id]);

  const metrics = useMemo(() => {
    const stored = servers.filter((server) => server.source !== "discovered").length;
    const discoveredOnly = servers.filter((server) => server.source === "discovered").length;
    const audited = servers.filter((server) => Boolean(server.last_audit_at)).length;
    const linked = servers.filter((server) => Boolean(server.project_id)).length;
    return { total: servers.length, stored, discoveredOnly, audited, linked };
  }, [servers]);

  async function refresh(preferredKey = selectedKey) {
    const [serverRows, projectRows] = await Promise.all([fetchServers(DEFAULT_USER_ID), fetchProjects(DEFAULT_USER_ID)]);
    setServers(serverRows);
    setProjects(projectRows);
    const availablePreferred = preferredKey && serverRows.some((server) => serverIdentity(server) === preferredKey) ? preferredKey : "";
    const nextKey = availablePreferred || (serverRows[0] ? serverIdentity(serverRows[0]) : "");
    if (nextKey) setSelectedKey(nextKey);
  }

  async function persistDraft() {
    setSaving(true);
    try {
      const saved = await saveServer({
        id: selectedServer?.id,
        userId: DEFAULT_USER_ID,
        projectId: draft.projectId || undefined,
        name: draft.name.trim() || draft.host.trim(),
        host: draft.host.trim(),
        port: Number(draft.port) || 22,
        username: draft.username.trim() || undefined,
        authType: draft.authType.trim() || undefined,
        sshCommand: draft.sshCommand.trim() || undefined,
        tags: draft.tags
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      });
      setActivity(`Сервер ${saved.name} сохранён в inventory.`);
      await refresh(serverIdentity(saved));
    } catch (error) {
      setActivity(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  async function saveSudoSecret() {
    if (!selectedServer || !sudoPassword) return;
    setSavingSecret(true);
    try {
      const status = await saveServerSudoPassword({ userId: DEFAULT_USER_ID, sshTarget: serverLabel(selectedServer), password: sudoPassword });
      setSudoPassword("");
      setSudoSecretStatus({ configured: status.sudoPasswordConfigured, updatedAt: status.updatedAt, warning: status.warning ?? null });
      setActivity(`Sudo-пароль сохранён для ${serverLabel(selectedServer)}. Пароль не передается в чат и не показывается агенту.`);
    } catch (error) {
      setActivity(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingSecret(false);
    }
  }

  async function removeSudoSecret() {
    if (!selectedServer) return;
    setSavingSecret(true);
    try {
      await deleteServerSudoPassword({ userId: DEFAULT_USER_ID, sshTarget: serverLabel(selectedServer) });
      setSudoSecretStatus({ configured: false, warning: null });
      setActivity(`Sudo-пароль удалён для ${serverLabel(selectedServer)}.`);
    } catch (error) {
      setActivity(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingSecret(false);
    }
  }

  return (
    <section className="serversConsole">
      <div className="sessionsToolbar">
        <label>
          Поиск
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="host, username, тег, источник" />
        </label>
        <label>
          Источник
          <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="stored">Сохраненные</option>
            <option value="discovered">Обнаруженные</option>
            <option value="stored+discovered">Сохраненные + обнаруженные</option>
          </select>
        </label>
        <label>
          Статус аудита
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="queued">В очереди</option>
            <option value="running">Выполняется</option>
            <option value="succeeded">Успешно</option>
            <option value="failed">Ошибка</option>
            <option value="timed_out">Таймаут</option>
          </select>
        </label>
        <button onClick={() => refresh(selectedKey)}>Обновить</button>
      </div>

      <div className="sessionsMetrics">
        <article className="panel">
          <div className="panelTitle">Видимые серверы</div>
          <strong className="metricValue">{metrics.total}</strong>
          <p className="muted">Сохраненный inventory плюс обнаруженные SSH targets из реальных сессий.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Управляемый inventory</div>
          <strong className="metricValue">{metrics.stored}</strong>
          <p className="muted">Серверы, явно сохраненные оператором.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Недавно audited</div>
          <strong className="metricValue">{metrics.audited}</strong>
          <p className="muted">Серверы с хотя бы одним записанным SSH-аудитом в истории сессий.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Связаны с проектами</div>
          <strong className="metricValue">{metrics.linked}</strong>
          <p className="muted">Серверы, уже привязанные к сохраненному профилю проекта.</p>
        </article>
      </div>

      {activity ? <section className="panel"><div className="panelTitle">Последнее действие</div><p>{activity}</p></section> : null}

      <div className="sessionsGrid">
        <section className="panel sessionListPanel">
          <div className="panelTitle">Inventory серверов</div>
          <div className="sessionList">
            {filteredServers.map((server) => {
              const activeTarget = describeActiveTarget(server.last_task_state ?? null);
              const active = serverIdentity(server) === serverIdentity(selectedServer);
              return (
                <button className={`sessionRow ${active ? "active" : ""}`} key={serverIdentity(server)} onClick={() => setSelectedKey(serverIdentity(server))}>
                  <div>
                    <strong>{server.name}</strong>
                    <p>{serverLabel(server)}</p>
                    <p>{activeTarget.label || (server.tags?.length ? server.tags.join(", ") : server.source)}</p>
                  </div>
                  <span className={`sessionBadge ${badgeTone(server.last_audit_status ?? server.latest_command_status ?? "unknown")}`}>
                    {humanStatus(server.last_audit_status ?? server.latest_command_status ?? server.source)}
                  </span>
                </button>
              );
            })}
            {filteredServers.length === 0 ? <p className="muted">Под текущие фильтры серверов нет.</p> : null}
          </div>
        </section>

        <section className="sessionDetailStack">
          <section className="panel">
            <div className="panelTitle">Обзор сервера</div>
            {!selectedServer ? <p className="muted">Выберите сервер, чтобы посмотреть историю и quick actions.</p> : null}
            {selectedServer ? (
              <div className="sessionOverview">
                <div className="overviewHeader">
                  <div>
                    <strong>{selectedServer.name}</strong>
                    <p>{serverLabel(selectedServer)}</p>
                    <div className="consoleMetaWrap">
                      {selectedServerActiveTarget.label ? <span className="sessionBadge ok">Окружение: {selectedServerActiveTarget.label}</span> : null}
                      {selectedServerActiveTarget.selectionRequired ? <span className="sessionBadge warn">Выберите окружение</span> : null}
                    </div>
                  </div>
                  <div className="approvalActionsBar">
                    {selectedServer.latest_session_id ? (
                      <>
                        <Link className="linkButton" href={`/chat?session=${selectedServer.latest_session_id}`}>
                          Открыть сессию
                        </Link>
                        <Link className="linkButton" href={`/logs?session=${selectedServer.latest_session_id}`}>
                          Открыть логи
                        </Link>
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="overviewGrid">
                  <div>
                    <span className="panelTitle">Источник</span>
                    <p>{selectedServer.source}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Последний аудит</span>
                    <p>{selectedServer.last_audit_at ? `${new Date(selectedServer.last_audit_at).toLocaleString()} · ${selectedServer.last_audit_status ?? "неизвестно"}` : "Аудит не записан"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Последняя команда</span>
                    <p>{selectedServer.latest_command_at ? `${new Date(selectedServer.latest_command_at).toLocaleString()} · ${selectedServer.latest_command_status ?? "неизвестно"}` : "Истории команд нет"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">SSH-команда</span>
                    <p>{selectedServer.ssh_command ?? serverSshCommand(selectedServer)}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Теги</span>
                    <p>{selectedServer.tags?.length ? selectedServer.tags.join(", ") : "Тегов нет"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Связанный проект</span>
                    <p>{linkedProject ? linkedProject.name : "Связанный проект не выбран"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Активное окружение</span>
                    <p>{selectedServerActiveTarget.label || (selectedServerActiveTarget.selectionRequired ? "Нужно выбрать" : "н/д")}</p>
                  </div>
                </div>
                <div className="approvalActionsBar">
                  <Link className="linkButton" href={quickActionHref(selectedServer, "Зайди на сервер ssh TARGET и проведи аудит сервера, выдай только полезную информацию для человека")}>
                    Аудит сервера
                  </Link>
                  <Link className="linkButton" href={quickActionHref(selectedServer, "Посмотри какой версии установлен докер на сервере TARGET")}>
                    Проверить Docker
                  </Link>
                  <Link className="linkButton" href={quickActionHref(selectedServer, "Проверь развернут ли GitLab на сервере TARGET")}>
                    Проверить GitLab
                  </Link>
                  {linkedProject ? (
                    <Link className="linkButton" href={`/projects?project=${encodeURIComponent(projectIdentity(linkedProject))}`}>
                      Открыть проект
                    </Link>
                  ) : null}
                </div>
                {serverPlaybooks.length > 0 ? (
                  <section className="actionCenter">
                    <div className="panelTitle">Центр действий</div>
                    <div className="actionCardGrid">
                      {serverPlaybooks.map((action) => (
                        <Link className="actionCard" href={serverPromptHref(selectedServer, action.prompt)} key={action.label}>
                          <strong>{action.label}</strong>
                          <p>{compactText(action.prompt, 140)}</p>
                        </Link>
                      ))}
                    </div>
                  </section>
                ) : null}
                {selectedServer.latest_command ? <pre className="shell approvalCommandPreview">{selectedServer.latest_command}</pre> : null}
                {selectedServer.last_task_state ? (
                  <details className="approvalTechnicalDetails">
                    <summary>Последний task state</summary>
                    <pre className="shell sessionStateBlock">{JSON.stringify(selectedServer.last_task_state, null, 2)}</pre>
                  </details>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="detailColumns">
            <section className="panel">
              <div className="panelTitle">Запись inventory</div>
              <label>
                Имя
                <input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} placeholder="Основной production host" />
              </label>
              <label>
                Host
                <input value={draft.host} onChange={(event) => setDraft((current) => ({ ...current, host: event.target.value }))} placeholder="100.75.157.31" />
              </label>
              <div className="detailColumns">
                <label>
                  Порт
                  <input value={draft.port} onChange={(event) => setDraft((current) => ({ ...current, port: event.target.value }))} placeholder="22" />
                </label>
                <label>
                  Username
                  <input value={draft.username} onChange={(event) => setDraft((current) => ({ ...current, username: event.target.value }))} placeholder="test" />
                </label>
              </div>
              <label>
                Тип auth
                <input value={draft.authType} onChange={(event) => setDraft((current) => ({ ...current, authType: event.target.value }))} placeholder="ssh_key" />
              </label>
              <label>
                SSH-команда
                <input value={draft.sshCommand} onChange={(event) => setDraft((current) => ({ ...current, sshCommand: event.target.value }))} placeholder="ssh user@host" />
              </label>
              <label>
                Tags
                <input value={draft.tags} onChange={(event) => setDraft((current) => ({ ...current, tags: event.target.value }))} placeholder="prod, gitlab, audit-target" />
              </label>
              <label>
                Связанный проект
                <select value={draft.projectId} onChange={(event) => setDraft((current) => ({ ...current, projectId: event.target.value }))}>
                  <option value="">Связанный проект не выбран</option>
                  {projects.map((project) => (
                    <option key={projectIdentity(project)} value={project.id ?? ""} disabled={!project.id}>
                      {project.name}{project.id ? "" : " (сначала сохраните проект)"}
                    </option>
                  ))}
                </select>
              </label>
              <div className="approvalActionsBar">
                <button disabled={saving || !draft.host.trim()} onClick={persistDraft}>
                  {saving ? "Сохраняю..." : selectedServer?.id ? "Обновить inventory" : "Сохранить в inventory"}
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panelTitle">Заметки оператора</div>
              {selectedServer ? (
                <section className="secretBox">
                  <div className="panelTitle">Root / sudo доступ</div>
                  <p className="muted">
                    Для команд с `sudo` агент использует этот пароль только как stdin к `sudo -S`; пароль не попадает в чат, prompt, command preview или terminal logs.
                  </p>
                  <div className="consoleMetaWrap">
                    <span className={`sessionBadge ${sudoSecretStatus.configured ? "ok" : "warn"}`}>
                      {sudoSecretStatus.configured ? "sudo-пароль сохранён" : "sudo-пароль не задан"}
                    </span>
                    {sudoSecretStatus.updatedAt ? <span className="metaBadge">обновлён {new Date(sudoSecretStatus.updatedAt).toLocaleString()}</span> : null}
                    {sudoSecretStatus.warning ? <p className="muted">{sudoSecretStatus.warning}</p> : null}
                  </div>
                  <label>
                    Sudo password
                    <input
                      type="password"
                      value={sudoPassword}
                      onChange={(event) => setSudoPassword(event.target.value)}
                      placeholder="Введите пароль sudo для этого сервера"
                      autoComplete="new-password"
                    />
                  </label>
                  <div className="approvalActionsBar">
                    <button disabled={savingSecret || !sudoPassword} onClick={saveSudoSecret}>
                      {savingSecret ? "Сохраняю..." : "Сохранить sudo-пароль"}
                    </button>
                    <button disabled={savingSecret || !sudoSecretStatus.configured} onClick={removeSudoSecret}>
                      Удалить
                    </button>
                  </div>
                </section>
              ) : null}
              <p className="muted">
                Inventory records — это metadata для оператора. Discovery берется из реальной истории SSH-команд, а сохранение сервера здесь закрепляет стабильное имя,
                теги и предпочтительные параметры подключения.
              </p>
              <ul className="consoleList">
                <li>Используйте теги для ролей: `prod`, `staging`, `gitlab`, `db`, `audit-target`.</li>
                <li>Если сервер только discovered, сохраните его в inventory, чтобы quick actions были привязаны к стабильной записи.</li>
                <li>Перед рискованным действием открывайте последнюю сессию, чтобы context и approvals оставались в одном месте.</li>
              </ul>
            </section>
          </section>
        </section>
      </div>
    </section>
  );
}

function quickActionHref(server: ServerInventoryRecord, template: string) {
  const target = server.username ? `${server.username}@${server.host}${server.port !== 22 ? `:${server.port}` : ""}` : `${server.host}${server.port !== 22 ? `:${server.port}` : ""}`;
  const prompt = template.replace("TARGET", target);
  const params = new URLSearchParams();
  if (server.latest_session_id) params.set("session", server.latest_session_id);
  if (server.project_id) params.set("project", server.project_id);
  params.set("prefill", prompt);
  return `/chat?${params.toString()}`;
}

function serverPromptHref(server: ServerInventoryRecord, prompt: string) {
  const params = new URLSearchParams();
  if (server.latest_session_id) params.set("session", server.latest_session_id);
  if (server.project_id) params.set("project", server.project_id);
  params.set("prefill", prompt);
  return `/chat?${params.toString()}`;
}

function selectedSessionHref(server: ServerInventoryRecord) {
  return server.latest_session_id ? `/chat?session=${server.latest_session_id}` : "/chat";
}

function serverIdentity(server: ServerInventoryRecord | null) {
  if (!server) return "";
  return server.id ?? `${server.username ?? ""}@${server.host}:${server.port}`;
}

function serverLabel(server: ServerInventoryRecord) {
  return `${server.username ? `${server.username}@` : ""}${server.host}:${server.port}`;
}

function serverSshCommand(server: ServerInventoryRecord) {
  const destination = `${server.username ? `${server.username}@` : ""}${server.host}`;
  return server.port === 22 ? `ssh ${destination}` : `ssh -p ${server.port} ${destination}`;
}

function projectIdentity(project: ProjectInventoryRecord | null) {
  if (!project) return "";
  return project.id ?? project.repo_url ?? project.workspace_path ?? project.name;
}

function humanStatus(value: string) {
  if (/succeeded|ok|done/i.test(value)) return "Успешно";
  if (/failed|error/i.test(value)) return "Ошибка";
  if (/timed_out/i.test(value)) return "Таймаут";
  if (/queued/i.test(value)) return "В очереди";
  if (/running/i.test(value)) return "Выполняется";
  if (/stored\+discovered/.test(value)) return "Отслеживается";
  if (/stored/.test(value)) return "Сохранен";
  if (/discovered/.test(value)) return "Обнаружен";
  return value || "Неизвестно";
}

function badgeTone(status: string) {
  if (/succeeded|ok|done/i.test(status)) return "ok";
  if (/failed|timed_out|error/i.test(status)) return "danger";
  if (/queued|running|approval/i.test(status)) return "warn";
  return "muted";
}

function compactText(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
}
