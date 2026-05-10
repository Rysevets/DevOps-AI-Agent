"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { fetchProjects, fetchServers, saveProject, type ProjectInventoryRecord, type ServerInventoryRecord } from "../lib/api";
import { describeActiveTarget } from "../lib/activeTarget";
import { buildProjectTargetPlaybooks } from "../lib/actionCenter";
import { buildDeploymentProfile, deriveDeploymentTargets, targetDisplayName, targetQuickPrompt, type DeploymentTargetDraft } from "../lib/deploymentTargets";
import { resolvePrimaryServerForProject, resolveRelatedServersForProject } from "../lib/inventoryLinks";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";
const PROJECT_QUERY_PARAM = "project";

export function ProjectsConsole() {
  const [projects, setProjects] = useState<ProjectInventoryRecord[]>([]);
  const [servers, setServers] = useState<ServerInventoryRecord[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [stackFilter, setStackFilter] = useState("all");
  const [activity, setActivity] = useState("");
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    name: "",
    repoUrl: "",
    defaultBranch: "main",
    stack: "",
    workspacePath: "",
    memorySummary: "",
    targets: [] as DeploymentTargetDraft[]
  });

  useEffect(() => {
    const fromUrl = new URL(window.location.href).searchParams.get(PROJECT_QUERY_PARAM);
    if (fromUrl) setSelectedKey(fromUrl);
    refresh(fromUrl ?? "").catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!selectedKey) return;
    const url = new URL(window.location.href);
    url.searchParams.set(PROJECT_QUERY_PARAM, selectedKey);
    window.history.replaceState({}, "", url);
  }, [selectedKey]);

  const filteredProjects = useMemo(() => {
    return projects.filter((project) => {
      const haystack = [
        project.name,
        project.repo_url ?? "",
        project.stack ?? "",
        project.workspace_path ?? "",
        project.source,
        project.target_host ?? "",
        project.target_path ?? "",
        project.workflow_kind ?? ""
      ]
        .join(" ")
        .toLowerCase();
      if (sourceFilter !== "all" && project.source !== sourceFilter) return false;
      if (stackFilter !== "all" && (project.stack ?? "unknown") !== stackFilter) return false;
      if (query.trim() && !haystack.includes(query.trim().toLowerCase())) return false;
      return true;
    });
  }, [projects, query, sourceFilter, stackFilter]);

  const selectedProject = useMemo(() => {
    return filteredProjects.find((project) => projectIdentity(project) === selectedKey) ?? filteredProjects[0] ?? null;
  }, [filteredProjects, selectedKey]);

  const relatedServers = useMemo(() => resolveRelatedServersForProject(selectedProject, servers), [selectedProject, servers]);
  const primaryServer = useMemo(() => resolvePrimaryServerForProject(selectedProject, servers), [selectedProject, servers]);
  const deploymentTargets = useMemo(() => deriveDeploymentTargets(selectedProject, relatedServers, primaryServer), [primaryServer, relatedServers, selectedProject]);
  const selectedProjectActiveTarget = useMemo(() => describeActiveTarget(selectedProject?.latest_task_state ?? null), [selectedProject]);
  const overviewPlaybooks = useMemo(() => {
    if (!selectedProject || deploymentTargets.length === 0) return [];
    const preferred =
      deploymentTargets.find((target) => {
        if (!selectedProjectActiveTarget.environment) return false;
        return (target.environment || "").toLowerCase() === selectedProjectActiveTarget.environment.toLowerCase();
      }) ?? deploymentTargets[0];
    return preferred ? buildProjectTargetPlaybooks(selectedProject, preferred) : [];
  }, [deploymentTargets, selectedProject, selectedProjectActiveTarget.environment]);

  useEffect(() => {
    if (!selectedProject) return;
    setDraft({
      name: selectedProject.name,
      repoUrl: selectedProject.repo_url ?? "",
      defaultBranch: selectedProject.default_branch ?? "main",
      stack: selectedProject.stack ?? "",
      workspacePath: selectedProject.workspace_path ?? selectedProject.target_path ?? "",
      memorySummary: selectedProject.memory_summary ?? "",
      targets: deploymentTargets
    });
  }, [deploymentTargets, selectedProject?.id, selectedProject?.name, selectedProject?.repo_url, selectedProject?.workspace_path, selectedProject?.memory_summary, selectedProject?.stack]);

  const metrics = useMemo(() => {
    const stored = projects.filter((project) => project.source !== "discovered").length;
    const withRepo = projects.filter((project) => Boolean(project.repo_url)).length;
    const withTarget = projects.filter((project) => Boolean(project.target_host || project.target_path)).length;
    const linkedServers = servers.filter((server) => Boolean(server.project_id)).length;
    const totalTargets = projects.reduce((count, project) => count + deriveDeploymentTargets(project, resolveRelatedServersForProject(project, servers), resolvePrimaryServerForProject(project, servers)).length, 0);
    return { total: projects.length, stored, withRepo, withTarget, linkedServers, totalTargets };
  }, [projects, servers]);

  async function refresh(preferredKey = selectedKey) {
    const [projectRows, serverRows] = await Promise.all([fetchProjects(DEFAULT_USER_ID), fetchServers(DEFAULT_USER_ID)]);
    setProjects(projectRows);
    setServers(serverRows);
    const availablePreferred = preferredKey && projectRows.some((project) => projectIdentity(project) === preferredKey) ? preferredKey : "";
    const nextKey = availablePreferred || (projectRows[0] ? projectIdentity(projectRows[0]) : "");
    if (nextKey) setSelectedKey(nextKey);
  }

  async function persistDraft() {
    setSaving(true);
    try {
      const saved = await saveProject({
        id: selectedProject?.id,
        userId: DEFAULT_USER_ID,
        name: draft.name.trim() || deriveNameFromRepo(draft.repoUrl) || "project",
        repoUrl: draft.repoUrl.trim() || undefined,
        defaultBranch: draft.defaultBranch.trim() || undefined,
        stack: draft.stack.trim() || undefined,
        workspacePath: draft.workspacePath.trim() || undefined,
        memorySummary: draft.memorySummary.trim() || undefined,
        deploymentProfile: buildDeploymentProfile(selectedProject?.deployment_profile ?? {}, draft.targets),
        metadata: selectedProject?.metadata ?? {}
      });
      setActivity(`Проект ${saved.name} сохранён в inventory.`);
      await refresh(projectIdentity(saved));
    } catch (error) {
      setActivity(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="sessionsConsole">
      <div className="sessionsToolbar">
        <label>
          Поиск
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="repo, host, стек, workspace" />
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
          Stack
          <select value={stackFilter} onChange={(event) => setStackFilter(event.target.value)}>
            <option value="all">Все</option>
            <option value="gitlab">gitlab</option>
            <option value="docker">docker</option>
            <option value="unknown">неизвестно</option>
          </select>
        </label>
        <button onClick={() => refresh(selectedKey)}>Обновить</button>
      </div>

      <div className="sessionsMetrics">
        <article className="panel">
          <div className="panelTitle">Видимые проекты</div>
          <strong className="metricValue">{metrics.total}</strong>
          <p className="muted">Сохраненный inventory плюс обнаруженный deploy-контекст из сессий и runbooks.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Управляемый inventory</div>
          <strong className="metricValue">{metrics.stored}</strong>
          <p className="muted">Проекты, явно сохраненные оператором.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">С repo / target</div>
          <strong className="metricValue">{metrics.withRepo}/{metrics.withTarget}</strong>
          <p className="muted">Проекты, у которых уже есть repo-контекст и deploy target.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Связанные серверы</div>
          <strong className="metricValue">{metrics.linkedServers}</strong>
          <p className="muted">Сохраненные серверы, уже привязанные к проектам.</p>
        </article>
        <article className="panel">
          <div className="panelTitle">Deploy targets</div>
          <strong className="metricValue">{metrics.totalTargets}</strong>
          <p className="muted">Именованные prod/staging/dr targets для quick actions и deploy workflows.</p>
        </article>
      </div>

      {activity ? <section className="panel"><div className="panelTitle">Последнее действие</div><p>{activity}</p></section> : null}

      <div className="sessionsGrid">
        <section className="panel sessionListPanel">
          <div className="panelTitle">Inventory проектов</div>
          <div className="sessionList">
            {filteredProjects.map((project) => {
              const activeTarget = describeActiveTarget(project.latest_task_state ?? null);
              const active = projectIdentity(project) === projectIdentity(selectedProject);
              return (
                <button className={`sessionRow ${active ? "active" : ""}`} key={projectIdentity(project)} onClick={() => setSelectedKey(projectIdentity(project))}>
                  <div>
                    <strong>{project.name}</strong>
                    <p>{project.repo_url ?? project.workspace_path ?? "Repo пока нет"}</p>
                    <p>{activeTarget.label || (project.target_host ? `${project.target_host} · ${project.target_path ?? ""}` : project.source)}</p>
                  </div>
                  <span className={`sessionBadge ${badgeTone(project.runbook_status ?? project.workflow_kind ?? project.source)}`}>
                    {humanLabel(project.stack ?? project.workflow_kind ?? project.source)}
                  </span>
                </button>
              );
            })}
            {filteredProjects.length === 0 ? <p className="muted">Под текущие фильтры проектов нет.</p> : null}
          </div>
        </section>

        <section className="sessionDetailStack">
          <section className="panel">
            <div className="panelTitle">Обзор проекта</div>
            {!selectedProject ? <p className="muted">Выберите проект, чтобы посмотреть repository, runbooks и deploy-контекст.</p> : null}
            {selectedProject ? (
              <div className="sessionOverview">
                <div className="overviewHeader">
                  <div>
                    <strong>{selectedProject.name}</strong>
                    <p>{selectedProject.repo_url ?? selectedProject.workspace_path ?? "Repository не привязан"}</p>
                    <div className="consoleMetaWrap">
                      {selectedProjectActiveTarget.label ? <span className="sessionBadge ok">Окружение: {selectedProjectActiveTarget.label}</span> : null}
                      {selectedProjectActiveTarget.selectionRequired ? <span className="sessionBadge warn">Выберите окружение</span> : null}
                    </div>
                  </div>
                  <div className="approvalActionsBar">
                    {selectedProject.latest_session_id ? (
                      <>
                        <Link className="linkButton" href={`/chat?session=${selectedProject.latest_session_id}`}>
                          Открыть сессию
                        </Link>
                        <Link className="linkButton" href={`/logs?session=${selectedProject.latest_session_id}`}>
                          Открыть логи
                        </Link>
                      </>
                    ) : null}
                  </div>
                </div>
                <div className="overviewGrid">
                  <div>
                    <span className="panelTitle">Источник</span>
                    <p>{selectedProject.source}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Стек</span>
                    <p>{selectedProject.stack ?? "неизвестно"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Deploy target</span>
                    <p>{[selectedProject.target_host ?? primaryServer?.host, selectedProject.target_path].filter(Boolean).join(" · ") || "Target не записан"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Активное окружение</span>
                    <p>{selectedProjectActiveTarget.label || (selectedProjectActiveTarget.selectionRequired ? "Нужно выбрать" : "н/д")}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Последняя активность</span>
                    <p>{selectedProject.latest_activity_at ? new Date(selectedProject.latest_activity_at).toLocaleString() : "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Статус runbook</span>
                    <p>{selectedProject.runbook_status ?? "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Runbook URL</span>
                    <p>{selectedProject.runbook_url ?? "н/д"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Связанный сервер</span>
                    <p>{primaryServer ? serverLabel(primaryServer) : "Связанный сервер не выбран"}</p>
                  </div>
                  <div>
                    <span className="panelTitle">Deploy targets</span>
                    <p>{draft.targets.length ? draft.targets.map((target) => targetDisplayName(target)).join(", ") : "Именованных targets пока нет"}</p>
                  </div>
                </div>
                <div className="approvalActionsBar">
                  <Link className="linkButton" href={projectActionHref(selectedProject, primaryServer, "Проанализируй проект TARGET и скажи, как лучше его деплоить безопасно")}>
                    Анализ проекта
                  </Link>
                  <Link className="linkButton" href={projectActionHref(selectedProject, primaryServer, "Сгенерируй Dockerfile и docker-compose.yml для проекта TARGET, но сначала оцени стек и риски")}>
                    Сгенерировать Docker setup
                  </Link>
                  {selectedProject.target_host || primaryServer ? (
                    <Link className="linkButton" href={projectActionHref(selectedProject, primaryServer, "Проверь текущее состояние деплоя проекта TARGET на сервере HOST")}>
                      Проверить deploy state
                    </Link>
                  ) : null}
                  {primaryServer ? (
                    <Link className="linkButton" href={`/servers?server=${encodeURIComponent(serverIdentity(primaryServer))}`}>
                      Открыть сервер
                    </Link>
                  ) : null}
                </div>
                {overviewPlaybooks.length > 0 ? (
                  <section className="actionCenter">
                    <div className="panelTitle">Центр действий</div>
                    <div className="actionCardGrid">
                      {overviewPlaybooks.map((action) => (
                        <Link className="actionCard" key={action.label} href={projectPromptHref(selectedProject, primaryServer, action.prompt)}>
                          <strong>{action.label}</strong>
                          <p>{compactText(action.prompt, 140)}</p>
                        </Link>
                      ))}
                    </div>
                  </section>
                ) : null}
                {selectedProject.memory_summary ? <pre className="shell approvalCommandPreview">{selectedProject.memory_summary}</pre> : null}
                {selectedProject.deployment_profile ? (
                  <details className="approvalTechnicalDetails">
                    <summary>Профиль деплоя</summary>
                    <pre className="shell sessionStateBlock">{JSON.stringify(selectedProject.deployment_profile, null, 2)}</pre>
                  </details>
                ) : null}
              </div>
            ) : null}
          </section>

          <section className="detailColumns">
            <section className="panel">
              <div className="panelTitle">Профиль проекта</div>
              <label>
                Имя
                <input value={draft.name} onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))} placeholder="telegram-app" />
              </label>
              <label>
                Repository URL
                <input value={draft.repoUrl} onChange={(event) => setDraft((current) => ({ ...current, repoUrl: event.target.value }))} placeholder="https://github.com/org/repo.git" />
              </label>
              <div className="detailColumns">
                <label>
                  Default branch
                  <input value={draft.defaultBranch} onChange={(event) => setDraft((current) => ({ ...current, defaultBranch: event.target.value }))} placeholder="main" />
                </label>
                <label>
                  Стек
                  <input value={draft.stack} onChange={(event) => setDraft((current) => ({ ...current, stack: event.target.value }))} placeholder="docker, gitlab, node, python" />
                </label>
              </div>
              <label>
                Workspace / путь установки
                <input value={draft.workspacePath} onChange={(event) => setDraft((current) => ({ ...current, workspacePath: event.target.value }))} placeholder="/srv/devops-app" />
              </label>
              <label>
                Сводка
                <textarea value={draft.memorySummary} onChange={(event) => setDraft((current) => ({ ...current, memorySummary: event.target.value }))} rows={5} placeholder="Известные deploy steps, caveats, healthcheck info..." />
              </label>
              <section className="targetEditor">
                <div className="panelTitle">Deploy targets</div>
                <p className="muted">Назовите реальные окружения: prod, staging, DR, QA. Эти targets станут якорем для deploy и verify prompts.</p>
                <div className="targetCardList">
                  {draft.targets.map((target, index) => (
                    <article className="targetCard" key={target.id || `${target.environment}-${index}`}>
                      <div className="targetCardHeader">
                        <strong>{targetDisplayName(target)}</strong>
                        <span className="sessionBadge muted">{target.host || "custom target"}</span>
                      </div>
                      <div className="detailColumns">
                        <label>
                          Окружение
                          <input value={target.environment} onChange={(event) => updateTarget(index, { environment: event.target.value })} placeholder="prod" />
                        </label>
                        <label>
                          Метка
                          <input value={target.name} onChange={(event) => updateTarget(index, { name: event.target.value })} placeholder="main cluster" />
                        </label>
                      </div>
                      <div className="detailColumns">
                        <label>
                          Связанный сервер
                          <select
                            value={target.serverId}
                            onChange={(event) => {
                              const linkedServer = relatedServers.find((server) => serverIdentity(server) === event.target.value) ?? null;
                              updateTarget(index, {
                                serverId: event.target.value,
                                host: linkedServer?.host ?? target.host
                              });
                            }}
                          >
                            <option value="">Custom / без связанного сервера</option>
                            {relatedServers.map((server) => (
                              <option key={serverIdentity(server)} value={serverIdentity(server)}>
                                {server.name} · {serverLabel(server)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          Host
                          <input value={target.host} onChange={(event) => updateTarget(index, { host: event.target.value })} placeholder="100.75.157.31" />
                        </label>
                      </div>
                      <div className="detailColumns">
                        <label>
                          Директория установки
                          <input value={target.installDir} onChange={(event) => updateTarget(index, { installDir: event.target.value })} placeholder="/srv/gitlab" />
                        </label>
                        <label>
                          URL
                          <input value={target.url} onChange={(event) => updateTarget(index, { url: event.target.value })} placeholder="https://gitlab.example.com" />
                        </label>
                      </div>
                      <div className="approvalActionsBar">
                        {buildProjectTargetPlaybooks(selectedProject ?? { name: "project", source: "discovered" }, target).map((action) => (
                          <Link className="linkButton" href={targetActionHref(selectedProject, target, action.prompt)} key={action.label}>
                            {action.label}
                          </Link>
                        ))}
                        <button type="button" onClick={() => removeTarget(index)}>Удалить</button>
                      </div>
                    </article>
                  ))}
                </div>
                <div className="approvalActionsBar">
                  <button type="button" onClick={addTarget}>Добавить target</button>
                </div>
              </section>
              <div className="approvalActionsBar">
                <button disabled={saving || !draft.name.trim()} onClick={persistDraft}>
                  {saving ? "Сохраняю..." : selectedProject?.id ? "Обновить проект" : "Сохранить проект"}
                </button>
              </div>
            </section>

            <section className="panel">
              <div className="panelTitle">Связанные серверы</div>
              {relatedServers.length > 0 ? (
                <ul className="consoleList">
                  {relatedServers.map((server) => (
                    <li key={serverIdentity(server)}>
                      <div>
                        <strong>{server.name}</strong> · {serverLabel(server)}
                        <div className="muted">
                          {(server.tags?.length ? `Теги: ${server.tags.join(", ")}` : server.last_audit_status ? `Последний аудит: ${server.last_audit_status}` : server.source)}
                        </div>
                      </div>
                      <div className="approvalActionsBar">
                        <Link className="linkButton" href={`/servers?server=${encodeURIComponent(serverIdentity(server))}`}>
                          Открыть сервер
                        </Link>
                        {server.latest_session_id ? (
                          <Link className="linkButton" href={`/chat?session=${server.latest_session_id}`}>
                            Открыть сессию
                          </Link>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  Связанных серверов пока нет. Сначала сохраните проект, затем привяжите сервер на странице <Link href="/servers">Серверы</Link>, чтобы deploy и audit flows имели стабильный target.
                </p>
              )}
            </section>

            <section className="panel">
              <div className="panelTitle">Заметки оператора</div>
              <p className="muted">
                Project inventory объединяет repo context, deploy history и сохраненные runbooks. Цель — дать агенту устойчивый профиль проекта,
                чтобы он не переоткрывал все заново из raw chat каждый раз.
              </p>
              <ul className="consoleList">
                <li>Один раз сохраните repo URL и workspace path, чтобы deploy prompts были grounded.</li>
                <li>Привяжите минимум один сервер к каждому deployable-проекту, чтобы `check deploy state` имел конкретный host.</li>
                <li>Для каждого реального окружения заведите отдельный target, чтобы prod/staging/DR не слипались в один размытый host.</li>
                <li>Используйте сводку для неочевидных healthcheck paths, env requirements и rollback notes.</li>
              </ul>
            </section>
          </section>
        </section>
      </div>
    </section>
  );

  function updateTarget(index: number, patch: Partial<DeploymentTargetDraft>) {
    setDraft((current) => ({
      ...current,
      targets: current.targets.map((target, currentIndex) => (currentIndex === index ? { ...target, ...patch } : target))
    }));
  }

  function removeTarget(index: number) {
    setDraft((current) => ({
      ...current,
      targets: current.targets.filter((_, currentIndex) => currentIndex !== index)
    }));
  }

  function addTarget() {
    const fallbackServer = relatedServers[0] ?? primaryServer;
    setDraft((current) => ({
      ...current,
      targets: [
        ...current.targets,
        {
          id: `target-${current.targets.length + 1}`,
          name: "",
          environment: current.targets.length === 0 ? "prod" : "",
          serverId: fallbackServer ? serverIdentity(fallbackServer) : "",
          host: fallbackServer?.host ?? selectedProject?.target_host ?? "",
          installDir: selectedProject?.target_path ?? selectedProject?.workspace_path ?? "",
          url: selectedProject?.runbook_url ?? ""
        }
      ]
    }));
  }
}

function projectActionHref(project: ProjectInventoryRecord, primaryServer: ServerInventoryRecord | null, template: string) {
  const target = project.repo_url ?? project.name;
  const host = project.target_host ?? (primaryServer ? serverLabel(primaryServer) : "");
  const prompt = template.replaceAll("TARGET", target).replaceAll("HOST", host);
  const preferredSessionId = project.latest_session_id ?? primaryServer?.latest_session_id ?? "";
  const params = new URLSearchParams();
  if (preferredSessionId) params.set("session", preferredSessionId);
  if (project.id) params.set("project", project.id);
  params.set("prefill", prompt);
  return `/chat?${params.toString()}`;
}

function projectPromptHref(project: ProjectInventoryRecord, primaryServer: ServerInventoryRecord | null, prompt: string) {
  const params = new URLSearchParams();
  const preferredSessionId = project.latest_session_id ?? primaryServer?.latest_session_id ?? "";
  if (preferredSessionId) params.set("session", preferredSessionId);
  if (project.id) params.set("project", project.id);
  params.set("prefill", prompt);
  return `/chat?${params.toString()}`;
}

function targetActionHref(project: ProjectInventoryRecord | null, target: DeploymentTargetDraft, template: string) {
  const effectiveProject: ProjectInventoryRecord = project ?? { name: "project", source: "discovered" };
  const prompt = targetQuickPrompt(effectiveProject, target, template);
  const params = new URLSearchParams();
  if (project?.latest_session_id) params.set("session", project.latest_session_id);
  if (project?.id) params.set("project", project.id);
  params.set("prefill", prompt);
  return `/chat?${params.toString()}`;
}

function projectIdentity(project: ProjectInventoryRecord | null) {
  if (!project) return "";
  return project.id ?? project.repo_url ?? project.workspace_path ?? project.name;
}

function humanLabel(value: string) {
  return value.replaceAll(/[_-]+/g, " ").replace(/^\w/, (char) => char.toUpperCase());
}

function badgeTone(value: string) {
  if (/ready|succeeded|ok|gitlab|docker/i.test(value) && !/failed|timed/i.test(value)) return "ok";
  if (/failed|timed_out|error/i.test(value)) return "danger";
  if (/queued|running|deploy/i.test(value)) return "warn";
  return "muted";
}

function deriveNameFromRepo(repoUrl: string) {
  const clean = repoUrl.replace(/\.git$/i, "").split(/[/:]/).filter(Boolean).at(-1);
  return clean ?? "";
}

function compactText(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
}

function serverIdentity(server: ServerInventoryRecord | null) {
  if (!server) return "";
  return server.id ?? `${server.username ?? ""}@${server.host}:${server.port}`;
}

function serverLabel(server: ServerInventoryRecord) {
  return `${server.username ? `${server.username}@` : ""}${server.host}:${server.port}`;
}
