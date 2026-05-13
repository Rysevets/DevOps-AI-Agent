"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, Circle, Clock, Copy, FileText, HardDrive, History, ListChecks, Loader2, MemoryStick, Plus, RefreshCw, Search, Send, Settings, ShieldAlert, Square, Terminal, XCircle, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type ApprovalRequest,
  type CommandRunRecord,
  type MemoryItem,
  type ModelProviderInfo,
  type ServerInventoryRecord,
  type SessionMessage,
  type SessionRecord,
  createSession,
  fetchModels,
  fetchServers,
  fetchServerSecretStatus,
  fetchSessionApprovals,
  fetchSessionMemory,
  fetchSessionMessages,
  fetchSessionSnapshot,
  fetchSessions,
  streamChat,
  cleanupApprovals,
  decideApproval,
  saveServerSudoPassword
} from "../lib/api";
import { InlineApprovalCard } from "./InlineApprovalCard";
import { ModelSettings, type ModelSettingsValue } from "./ModelSettings";
import { presentApproval } from "../lib/approvalPresentation";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";
const LEGACY_DEFAULT_SESSION_ID = "00000000-0000-0000-0000-000000000001";
const SESSION_STORAGE_KEY = "devops-agent.activeSessionId";
const SESSION_MESSAGES_PREFIX = "devops-agent.sessionMessages.";
const SESSION_META_STORAGE_KEY = "devops-agent.sessionMeta.v1";
const MODEL_SETTINGS_STORAGE_KEY = "devops-agent.modelSettings";
const DEFAULT_MODEL_SETTINGS: ModelSettingsValue = { provider: "local", model: "devops-qwen36" };
const SESSION_QUERY_PARAM = "session";
const PROJECT_QUERY_PARAM = "project";
const PREFILL_QUERY_PARAM = "prefill";
type EnvironmentOption = { environment?: string | null; name?: string | null; host?: string | null; installDir?: string | null };
type ChatItem = { role: string; content: string; metadata?: Record<string, unknown>; approval?: ApprovalRequest; resolved?: boolean };
type SessionMeta = { title?: string; projectFolder?: string; updatedAt?: string };
type AgentActivityStatus =
  | "idle"
  | "thinking"
  | "planning"
  | "waiting_approval"
  | "queued"
  | "running"
  | "verifying"
  | "summarizing"
  | "done"
  | "failed"
  | "needs_attention";
type InspectorTab = "approval" | "terminal" | "diff" | "logs" | "memory" | "runbook";
type RiskMode = "Safe" | "Operator" | "Admin";

export function ChatWorkspace() {
  const [input, setInput] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [status, setStatus] = useState("idle");
  const [terminal, setTerminal] = useState("");
  const [diff] = useState("");
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [servers, setServers] = useState<ServerInventoryRecord[]>([]);
  const [selectedServerKey, setSelectedServerKey] = useState("");
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [activeSession, setActiveSession] = useState<SessionRecord | null>(null);
  const [commands, setCommands] = useState<CommandRunRecord[]>([]);
  const [modelProviders, setModelProviders] = useState<ModelProviderInfo[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [model, setModel] = useState<ModelSettingsValue>(DEFAULT_MODEL_SETTINGS);
  const [modelPreferenceLoaded, setModelPreferenceLoaded] = useState(false);
  const [syncUntil, setSyncUntil] = useState(0);
  const [activeInspectorTab, setActiveInspectorTab] = useState<InspectorTab>("terminal");
  const [riskMode, setRiskMode] = useState<RiskMode>("Safe");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const activeRequestId = useRef(0);
  const isSendingRef = useRef(false);
  const hydratedSessionRef = useRef("");
  const consumedPrefillRef = useRef("");
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const hasPendingApproval = approvals.some((approval) => approval.status === "pending");
  const canSend = Boolean(sessionId) && input.trim().length > 0 && !hasPendingApproval && (status === "idle" || status === "done" || status === "error");
  const activeTarget = activeTargetState(activeSession);
  const selectedServer = useMemo(() => servers.find((server) => serverIdentity(server) === selectedServerKey) ?? null, [selectedServerKey, servers]);
  const agentStatus = useMemo(() => normalizeAgentStatus(status, approvals, commands), [approvals, commands, status]);
  const resultStatus = useMemo(() => deriveResultStatus(status, approvals, commands), [approvals, commands, status]);
  const taskSummary = useMemo(
    () => buildTaskSummary(activeSession, selectedServer, activeTarget.label, agentStatus, resultStatus, commands, approvals),
    [activeSession, activeTarget.label, agentStatus, approvals, commands, resultStatus, selectedServer]
  );
  const latestCommand = commands[0] ?? null;
  const activeProjectLabel = projectId || activeSession?.project_id || "нет";
  const activeServerLabel = selectedServer ? serverLabel(selectedServer) : activeTarget.label || "нет";
  const statusDots = useMemo(() => buildStatusDots(modelProviders, commands, status), [commands, modelProviders, status]);

  function extendSyncWindow(ms = 15000) {
    setSyncUntil((current) => Math.max(current, Date.now() + ms));
  }

  function applyApprovalDecision(decision: string, output?: string) {
    if (output) setTerminal(output);
    extendSyncWindow(10000);
    const decisionText = `${decision}\n${output ?? ""}`;
    if (/queued|выполняется в фоне|command_runner|command_runs/i.test(decisionText)) {
      setStatus("queued");
      extendSyncWindow(30000);
    }
    setMessages((items) => [...items, { role: "assistant", content: decision }]);
    refreshSnapshot().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
    refreshMemory().catch(() => undefined);
    if (!/queued|выполняется в фоне|command_runner|command_runs/i.test(decisionText)) setStatus("done");
  }

  async function refreshApprovals() {
    if (!sessionId) return;
    const pending = await fetchSessionApprovals(sessionId);
    setApprovals(pending);
    const firstPending = pending[0];
    if (firstPending) {
      setMessages((items) => attachPendingApproval(items, firstPending));
      if (status !== "streaming") setStatus("waiting_for_approval");
    }
    if (pending.length === 0 && status === "waiting_for_approval") setStatus("done");
  }

  async function refreshSessions() {
    const list = await fetchSessions(DEFAULT_USER_ID);
    setSessions((current) => {
      if (!sessionId || list.some((item) => item.id === sessionId)) return list;
      const fallback = current.find((item) => item.id === sessionId) ?? (activeSession ? { ...activeSession, id: sessionId } : { id: sessionId });
      return [fallback, ...list];
    });
  }

  async function refreshServers() {
    const rows = await fetchServers(DEFAULT_USER_ID);
    setServers(rows);
    if (selectedServerKey && rows.some((server) => serverIdentity(server) === selectedServerKey)) return;
    if (!selectedServerKey && rows[0]) setSelectedServerKey(serverIdentity(rows[0]));
  }

  async function refreshSnapshot() {
    if (!sessionId) return;
    const snapshot = await fetchSessionSnapshot(sessionId);
    if (!snapshot) return;
    setActiveSession(snapshot.session ?? null);
    setProjectId(snapshot.session?.project_id ?? projectIdFromUrl());
    setCommands(snapshot.commands ?? []);
    const backendHistory = snapshot.messages.filter(isVisibleChatMessage).map(toChatItem);
    if (backendHistory.length > 0) setMessages(backendHistory);
    const latestCommand = snapshot.commands?.[0];
    if (latestCommand?.stdout) setTerminal(latestCommand.stdout);
    if (latestCommand?.stderr && !latestCommand.stdout) setTerminal(latestCommand.stderr);
    if (snapshot.pendingApprovals) {
      setApprovals(snapshot.pendingApprovals);
      const firstPending = snapshot.pendingApprovals[0];
      if (firstPending) {
        setMessages((items) => attachPendingApproval(items, firstPending));
        setStatus("waiting_for_approval");
      } else if (status === "waiting_for_approval") {
        setStatus("done");
      }
    }
    if (latestCommand && ["queued", "running", "waiting_approval"].includes(latestCommand.status)) {
      setStatus(latestCommand.status === "waiting_approval" ? "waiting_for_approval" : latestCommand.status);
      extendSyncWindow(30000);
    } else if (status === "queued" || status === "running" || status === "running_command") {
      setStatus("done");
    }
  }

  async function refreshMemory() {
    if (!sessionId) return;
    setMemories(await fetchSessionMemory(sessionId, DEFAULT_USER_ID));
  }

  useEffect(() => {
    const fromUrl = new URL(window.location.href).searchParams.get(SESSION_QUERY_PARAM);
    const projectFromUrl = new URL(window.location.href).searchParams.get(PROJECT_QUERY_PARAM) ?? "";
    const saved = window.localStorage.getItem(SESSION_STORAGE_KEY);
    const nextSessionId = fromUrl || saved || LEGACY_DEFAULT_SESSION_ID;
    window.localStorage.setItem(SESSION_STORAGE_KEY, nextSessionId);
    setSessionId(nextSessionId);
    setProjectId(projectFromUrl);
  }, []);

  useEffect(() => {
    const savedModel = readSavedModelSettings();
    setModel(savedModel);
    fetchModels()
      .then((providers) => {
        setModelProviders(providers);
        setModel(normalizeModelSelection(savedModel, providers));
      })
      .catch((error) => setTerminal(error instanceof Error ? error.message : String(error)))
      .finally(() => {
        setModelPreferenceLoaded(true);
        setModelsLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!modelPreferenceLoaded) return;
    writeSavedModelSettings(model);
  }, [model, modelPreferenceLoaded]);

  useEffect(() => {
    if (!sessionId) return;
    const url = new URL(window.location.href);
    url.searchParams.set(SESSION_QUERY_PARAM, sessionId);
    if (projectId) url.searchParams.set(PROJECT_QUERY_PARAM, projectId);
    else url.searchParams.delete(PROJECT_QUERY_PARAM);
    window.history.replaceState({}, "", url);
  }, [sessionId, projectId]);

  useEffect(() => {
    if (!sessionId) return;
    const url = new URL(window.location.href);
    const prefill = url.searchParams.get(PREFILL_QUERY_PARAM)?.trim() ?? "";
    if (!prefill || consumedPrefillRef.current === `${sessionId}:${prefill}`) return;
    consumedPrefillRef.current = `${sessionId}:${prefill}`;
    setInput(prefill);
    url.searchParams.delete(PREFILL_QUERY_PARAM);
    window.history.replaceState({}, "", url);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const localHistory = readLocalSessionMessages(sessionId);
    setMessages(localHistory);
    hydratedSessionRef.current = sessionId;
    fetchSessionMessages(sessionId)
      .then((history) => {
        const backendHistory = history.filter(isVisibleChatMessage).map(toChatItem);
        if (backendHistory.length > 0) setMessages(backendHistory);
      })
      .then(() => refreshSnapshot())
      .then(() => refreshApprovals())
      .then(() => refreshSessions())
      .then(() => refreshServers())
      .then(() => refreshMemory())
      .catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || hydratedSessionRef.current !== sessionId) return;
    writeLocalSessionMessages(sessionId, messages);
  }, [messages, sessionId]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      refreshApprovals().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
    }, 2500);
    return () => window.clearInterval(interval);
  }, [status, sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    if (!["queued", "running", "running_command"].includes(status) && syncUntil <= Date.now()) return;
    const interval = window.setInterval(() => {
      refreshSnapshot().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
      refreshMemory().catch(() => undefined);
      if (syncUntil <= Date.now() && !["queued", "running", "running_command"].includes(status)) {
        setSyncUntil(0);
      }
    }, 2500);
    return () => window.clearInterval(interval);
  }, [status, sessionId, syncUntil]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if (event.key === "Escape") setPaletteOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    document.title = `DevOps Agent · ${activityLabel(agentStatus)}`;
  }, [agentStatus]);

  useEffect(() => {
    const node = chatScrollRef.current;
    if (!node) return;
    if (shouldAutoScrollRef.current) {
      node.scrollTop = node.scrollHeight;
      setShowJumpToLatest(false);
    } else {
      setShowJumpToLatest(true);
    }
  }, [messages, status]);

  function handleChatScroll() {
    const node = chatScrollRef.current;
    if (!node) return;
    const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
    const atBottom = distanceFromBottom < 80;
    shouldAutoScrollRef.current = atBottom;
    if (atBottom) setShowJumpToLatest(false);
  }

  function jumpToLatest() {
    const node = chatScrollRef.current;
    if (!node) return;
    shouldAutoScrollRef.current = true;
    node.scrollTop = node.scrollHeight;
    setShowJumpToLatest(false);
  }

  async function createNewSession() {
    const nextSessionId = newSessionId();
    try {
      await createSession({ sessionId: nextSessionId, userId: DEFAULT_USER_ID, projectId: projectId || undefined, provider: model.provider, model: model.model });
    } catch (error) {
      setTerminal(error instanceof Error ? error.message : String(error));
    }
    window.localStorage.setItem(SESSION_STORAGE_KEY, nextSessionId);
    activeRequestId.current = 0;
    isSendingRef.current = false;
    hydratedSessionRef.current = nextSessionId;
    setSessionId(nextSessionId);
    setMessages([]);
    setApprovals([]);
    setMemories([]);
    setActiveSession(null);
    setCommands([]);
    setTerminal("");
    setStatus("idle");
    setSyncUntil(0);
    setInput("");
    refreshSessions().catch(() => undefined);
  }

  function switchSession(nextSessionId: string) {
    if (!nextSessionId || nextSessionId === sessionId) return;
    window.localStorage.setItem(SESSION_STORAGE_KEY, nextSessionId);
    activeRequestId.current = 0;
    isSendingRef.current = false;
    setSessionId(nextSessionId);
    setMessages([]);
    setApprovals([]);
    setMemories([]);
    setActiveSession(null);
    setCommands([]);
    setTerminal("");
    setStatus("idle");
    setSyncUntil(0);
  }

  async function send() {
    const message = input.trim();
    if (!message || !sessionId || isSendingRef.current) return;
    isSendingRef.current = true;
    setInput("");
    setStatus("streaming");
    const requestId = activeRequestId.current + 1;
    activeRequestId.current = requestId;
    const assistantIndex = messages.length + 1;
    rememberSessionTitle(sessionId, message);
    setMessages((items) => [...items, { role: "user", content: message }, { role: "assistant", content: "" }]);

    await streamChat(
      {
        userId: DEFAULT_USER_ID,
        sessionId,
        projectId: projectId || undefined,
        message,
        provider: model.provider,
        model: model.model,
        selectedServer: selectedServer ? selectedServerPayload(selectedServer) : undefined
      },
      (event) => {
        if (activeRequestId.current !== requestId) return;
        if (event.type === "token") {
          const token = String(event.data);
          setMessages((items) => {
            return items.map((item, index) => (index === assistantIndex ? { ...item, content: item.content + token } : item));
          });
        }
        if (event.type === "status") setStatus(String(event.data));
        if (event.type === "error") {
          setStatus("error");
          setTerminal(String(event.data));
          setMessages((items) => {
            return items.map((item, index) => (index === assistantIndex && item.role === "assistant" && !item.content ? { ...item, content: String(event.data) } : item));
          });
        }
        if (event.type === "tool_result") {
          const result = event.data as any;
          if (result.output) setTerminal(result.output);
          if (result.error) setTerminal(result.error);
          if (result.status === "approval_required") {
            const approval = approvalFromToolResult(result);
            setMessages((items) => items.map((item, index) => (index === assistantIndex ? { ...item, approval } : item)));
            setStatus("waiting_for_approval");
            extendSyncWindow(10000);
            refreshSnapshot().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
            refreshApprovals();
          }
        }
        if (event.type === "done") {
          setStatus(event.data === "waiting_for_approval" ? "waiting_for_approval" : "done");
          activeRequestId.current = 0;
          isSendingRef.current = false;
          refreshSnapshot().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
          refreshApprovals();
          refreshMemory();
          refreshServers();
        }
      }
    ).catch((error) => {
      setStatus("error");
      activeRequestId.current = 0;
      isSendingRef.current = false;
      setTerminal(error instanceof Error ? error.message : String(error));
    });
  }

  return (
    <main className="operatorShell">
      <TopBar
        project={activeProjectLabel}
        server={activeServerLabel}
        sessionId={sessionId}
        model={model}
        riskMode={riskMode}
        statusDots={statusDots}
        onRiskMode={setRiskMode}
        onNewTask={createNewSession}
      />

      <div className="workspaceLayout">
        <aside className="leftSidebar sidebarScroll">
          <nav className="operatorNav" aria-label="Навигация оператора">
            {operatorNav.map((item) => {
              const Icon = item.icon;
              return (
                <Link className={item.href === "/chat" || item.href === "/" ? "active" : ""} href={item.href} key={item.href}>
                  <Icon size={15} />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <section className="sidebarSection">
            <div className="sectionTitle">Сессии</div>
            <select value={sessionId} onChange={(event) => switchSession(event.target.value)}>
              <option value={sessionId}>{sessionId ? sessionOptionTitle(activeSession ?? sessions.find((item) => item.id === sessionId) ?? { id: sessionId }) : "загрузка..."}</option>
              {sessions
                .filter((item) => item.id !== sessionId)
                .map((item) => (
                  <option value={item.id} key={item.id}>
                    {sessionOptionTitle(item)}
                  </option>
                ))}
            </select>
            <button className="compactButton" title="Новая задача" onClick={createNewSession}>
              <Plus size={14} />
              Новая задача
            </button>
          </section>

          <section className="sidebarSection">
            <div className="sectionTitle">Текущий контекст</div>
            <dl className="contextList">
              <div>
                <dt>Проект</dt>
                <dd>{activeProjectLabel}</dd>
              </div>
              <div>
                <dt>Сервер</dt>
                <dd>{activeServerLabel}</dd>
              </div>
              <div>
                <dt>Сессия</dt>
                <dd>{sessionId ? shortSessionId(sessionId) : "загрузка"}</dd>
              </div>
              <div>
                <dt>Режим</dt>
                <dd>{riskModeLabel(riskMode)}</dd>
              </div>
              <div>
                <dt>Модель</dt>
                <dd>{model.model || "нет"}</dd>
              </div>
            </dl>
          </section>

          <section className="sidebarSection">
            <div className="sectionTitle">Выбор target</div>
            <select value={selectedServerKey} onChange={(event) => setSelectedServerKey(event.target.value)}>
              <option value="">Сервер не выбран</option>
              {servers.map((server) => (
                <option value={serverIdentity(server)} key={serverIdentity(server)}>
                  {server.name} · {serverLabel(server)}
                </option>
              ))}
            </select>
            <button className="compactButton" title="Обновить серверы" onClick={refreshServers}>
              <RefreshCw size={14} />
              Обновить
            </button>
          </section>

          <ModelSettings value={model} providers={modelProviders} loading={modelsLoading} onChange={setModel} />
        </aside>

        <section className="centerWorkspace">
          <TaskSummaryCard summary={taskSummary} onOpenTab={setActiveInspectorTab} />
          <CompactTimeline
            agentStatus={agentStatus}
            approvals={approvals}
            commands={commands}
            onOpenTab={setActiveInspectorTab}
          />

          <div className="chatScroll" ref={chatScrollRef} onScroll={handleChatScroll}>
            {messages.length === 0 ? (
              <div className="emptyChat">
                <div className="agentLine">
                  <span className="roleName">агент</span>
                  <ActivityBadge status="idle" />
                </div>
                <p>Готов к задаче. Выберите target, режим риска и опишите DevOps-операцию.</p>
              </div>
            ) : null}
            {messages.map((message, index) => (
              <article className={`chatMessage ${message.role}`} key={`${message.role}-${index}`}>
                <div className="agentLine">
                  <span className="roleName">{message.role === "assistant" ? "агент" : message.role === "user" ? "вы" : message.role}</span>
                  {message.role === "assistant" ? <ActivityBadge status={index === messages.length - 1 ? agentStatus : messageStatus(message, index, messages.length)} /> : null}
                </div>
                <div className="messageBody">
                  {message.content || (message.role === "assistant" ? activityPlaceholder(agentStatus) : "")}
                  {message.approval && !message.resolved ? (
                    <InlineApprovalCard
                      approval={message.approval}
                      userId={DEFAULT_USER_ID}
                      onChanged={refreshApprovals}
                      onRunning={() => {
                        setActiveInspectorTab("terminal");
                        setStatus("running_command");
                      }}
                      onDecision={(decision, output) => {
                        setMessages((items) => items.map((item, itemIndex) => (itemIndex === index ? { ...item, resolved: true } : item)));
                        applyApprovalDecision(decision, output);
                      }}
                    />
                  ) : null}
                  {environmentOptions(message).length > 0 ? (
                    <div className="environmentPicker">
                      <div className="sectionTitle">Выбор окружения</div>
                      <div className="chipRow">
                        {environmentOptions(message).map((option) => (
                          <button
                            className="chipButton"
                            key={`${option.environment ?? option.name ?? "target"}-${option.host ?? ""}-${option.installDir ?? ""}`}
                            type="button"
                            onClick={() => sendSuggestedEnvironment(option)}
                            disabled={isSendingRef.current || hasPendingApproval}
                          >
                            {option.environment ?? option.name ?? "target"}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {message.role === "assistant" ? (
                    <div className="chipRow">
                      <button className="chipButton" onClick={() => setActiveInspectorTab("terminal")}>Команда</button>
                      <button className="chipButton" onClick={() => setActiveInspectorTab("logs")}>Логи</button>
                      <button className="chipButton" onClick={() => setInput("Объясни последний результат и предложи безопасный следующий шаг.")}>Объяснить</button>
                      <button className="chipButton" onClick={() => setActiveInspectorTab("runbook")}>В runbook</button>
                    </div>
                  ) : null}
                </div>
              </article>
            ))}
            {showJumpToLatest ? (
              <button className="jumpLatest" onClick={jumpToLatest}>
                К последнему
              </button>
            ) : null}
          </div>

          <footer className="chatInput">
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              rows={3}
              placeholder="Опишите задачу для DevOps-оператора..."
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") void send();
              }}
            />
            <button title="Отправить" disabled={!canSend} onClick={send}>
              <Send size={16} />
            </button>
          </footer>
        </section>

        <RightInspector
          activeTab={activeInspectorTab}
          onTab={setActiveInspectorTab}
          approvals={approvals}
          commands={commands}
          diff={diff}
          terminalFallback={terminal}
          memories={memories}
          session={activeSession}
          selectedServer={selectedServer}
          userId={DEFAULT_USER_ID}
          sessionId={sessionId}
          agentStatus={agentStatus}
          latestCommand={latestCommand}
          onApprovalChanged={refreshApprovals}
          onApprovalResult={setTerminal}
          onApprovalRunning={() => setStatus("running_command")}
          onApprovalDecision={applyApprovalDecision}
          onUsePrompt={setInput}
        />
      </div>

      {paletteOpen ? (
        <CommandPalette
          onClose={() => setPaletteOpen(false)}
          onPick={(prompt, tab) => {
            if (tab) setActiveInspectorTab(tab);
            if (prompt) setInput(prompt);
            setPaletteOpen(false);
          }}
        />
      ) : null}
    </main>
  );

  function sendSuggestedEnvironment(option: EnvironmentOption) {
    const label = option.environment ?? option.name ?? "target";
    const hostPart = option.host ? ` на ${option.host}` : "";
    const pathPart = option.installDir ? ` в ${option.installDir}` : "";
    setInput(`используй ${label}${hostPart}${pathPart}`);
    window.setTimeout(() => {
      void sendWithText(`используй ${label}${hostPart}${pathPart}`);
    }, 0);
  }

  async function sendWithText(forcedMessage: string) {
    if (!sessionId || isSendingRef.current) return;
    const previous = input;
    setInput(forcedMessage);
    await Promise.resolve();
    const message = forcedMessage.trim();
    if (!message) {
      setInput(previous);
      return;
    }
    isSendingRef.current = true;
    setInput("");
    setStatus("streaming");
    const requestId = activeRequestId.current + 1;
    activeRequestId.current = requestId;
    const assistantIndex = messages.length + 1;
    rememberSessionTitle(sessionId, message);
    setMessages((items) => [...items, { role: "user", content: message }, { role: "assistant", content: "" }]);

    await streamChat(
      {
        userId: DEFAULT_USER_ID,
        sessionId,
        projectId: projectId || undefined,
        message,
        provider: model.provider,
        model: model.model,
        selectedServer: selectedServer ? selectedServerPayload(selectedServer) : undefined
      },
      (event) => {
        if (activeRequestId.current !== requestId) return;
        if (event.type === "token") {
          const token = String(event.data);
          setMessages((items) => items.map((item, index) => (index === assistantIndex ? { ...item, content: item.content + token } : item)));
        }
        if (event.type === "status") setStatus(String(event.data));
        if (event.type === "error") {
          setStatus("error");
          setTerminal(String(event.data));
          setMessages((items) => items.map((item, index) => (index === assistantIndex && item.role === "assistant" && !item.content ? { ...item, content: String(event.data) } : item)));
        }
        if (event.type === "tool_result") {
          const result = event.data as any;
          if (result.output) setTerminal(result.output);
          if (result.error) setTerminal(result.error);
          if (result.status === "approval_required") {
            const approval = approvalFromToolResult(result);
            setMessages((items) => items.map((item, index) => (index === assistantIndex ? { ...item, approval } : item)));
            setStatus("waiting_for_approval");
            extendSyncWindow(10000);
            refreshSnapshot().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
            refreshApprovals();
          }
        }
        if (event.type === "done") {
          setStatus(event.data === "waiting_for_approval" ? "waiting_for_approval" : "done");
          activeRequestId.current = 0;
          isSendingRef.current = false;
          refreshSnapshot().catch((error) => setTerminal(error instanceof Error ? error.message : String(error)));
          refreshApprovals();
          refreshMemory();
          refreshServers();
        }
      }
    ).catch((error) => {
      setStatus("error");
      activeRequestId.current = 0;
      isSendingRef.current = false;
      setTerminal(error instanceof Error ? error.message : String(error));
    });
  }
}

const operatorNav = [
  { label: "Чат", href: "/chat", icon: Terminal },
  { label: "Проекты", href: "/projects", icon: HardDrive },
  { label: "Серверы", href: "/servers", icon: Circle },
  { label: "Runbooks", href: "/terminal", icon: FileText },
  { label: "Подтверждения", href: "/approvals", icon: ShieldAlert },
  { label: "История команд", href: "/logs", icon: History },
  { label: "Логи", href: "/logs", icon: ListChecks },
  { label: "Память", href: "/sessions", icon: MemoryStick },
  { label: "Политики", href: "/policies", icon: AlertTriangle },
  { label: "Настройки", href: "/settings", icon: Settings }
];

function TopBar({
  project,
  server,
  sessionId,
  model,
  riskMode,
  statusDots,
  onRiskMode,
  onNewTask
}: {
  project: string;
  server: string;
  sessionId: string;
  model: ModelSettingsValue;
  riskMode: RiskMode;
  statusDots: Array<{ label: string; tone: "ok" | "warn" | "error" | "muted" }>;
  onRiskMode: (mode: RiskMode) => void;
  onNewTask: () => void;
}) {
  return (
    <header className="operatorTopBar">
      <div className="topTitle">DevOps Agent</div>
      <div className="topContext">
        <span>проект: {project}</span>
        <span>сервер: {server}</span>
        <span>сессия: {sessionId ? shortSessionId(sessionId) : "загрузка"}</span>
        <span>модель: {model.provider}/{model.model || "нет"}</span>
        <label className="modeSelect">
          режим:
          <select value={riskMode} onChange={(event) => onRiskMode(event.target.value as RiskMode)}>
            <option value="Safe">Безопасный</option>
            <option value="Operator">Оператор</option>
            <option value="Admin">Админ</option>
          </select>
        </label>
      </div>
      <div className="topStatus">
        {statusDots.map((dot) => (
          <span className={`statusDot ${dot.tone}`} key={dot.label}>
            <i />
            {dot.label}
          </span>
        ))}
      </div>
      <div className="topActions">
        <button className="compactButton" onClick={onNewTask}>
          <Plus size={14} />
          Новая задача
        </button>
        <button className="dangerButton" title="Аварийная остановка, заглушка">
          <Square size={13} />
          Стоп
        </button>
      </div>
    </header>
  );
}

function TaskSummaryCard({
  summary,
  onOpenTab
}: {
  summary: ReturnType<typeof buildTaskSummary>;
  onOpenTab: (tab: InspectorTab) => void;
}) {
  return (
    <section className="taskSummary">
      <div className="summaryMain">
        <div>
          <div className="sectionTitle">Сводка задачи</div>
          <h2>{summary.title}</h2>
          <p>{summary.shortFindings}</p>
        </div>
        <div className="summaryBadges">
          <span className={`metaBadge ${summary.executionTone}`}>выполнение: {statusLabel(summary.execution)}</span>
          <span className={`metaBadge ${summary.resultTone}`}>результат: {statusLabel(summary.result)}</span>
          <strong>{summary.display}</strong>
        </div>
      </div>
      <div className="summaryGrid">
        <span>target: {summary.target}</span>
        <span>риск: {summary.risk}</span>
        <span>дальше: {summary.nextAction}</span>
      </div>
      <div className="chipRow">
        <button className="chipButton" onClick={() => onOpenTab("terminal")}>Терминал</button>
        <button className="chipButton">План очистки</button>
        <button className="chipButton" onClick={() => onOpenTab("runbook")}>Сохранить runbook</button>
        <button className="chipButton" onClick={() => onOpenTab("terminal")}>Повторить ошибочную</button>
        <button className="chipButton" onClick={() => onOpenTab("logs")}>Открыть логи</button>
        <button className="chipButton" onClick={() => onOpenTab("terminal")}>Объяснить ошибку</button>
      </div>
    </section>
  );
}

function CompactTimeline({
  agentStatus,
  approvals,
  commands,
  onOpenTab
}: {
  agentStatus: AgentActivityStatus;
  approvals: ApprovalRequest[];
  commands: CommandRunRecord[];
  onOpenTab: (tab: InspectorTab) => void;
}) {
  const steps = buildCompactSteps(agentStatus, approvals, commands);
  return (
    <section className="operationStrip">
      {steps.map((step) => (
        <button className={`opStep ${step.status}`} key={step.title} onClick={() => onOpenTab(step.tab)}>
          <span className="timelineDot" />
          <span>
            <strong>{step.title}</strong>
            <small>{step.description}</small>
          </span>
        </button>
      ))}
    </section>
  );
}

function ActivityBadge({ status }: { status: AgentActivityStatus }) {
  const Icon = status === "running" || status === "thinking" || status === "planning" ? Loader2 : status === "failed" ? XCircle : status === "done" ? CheckCircle2 : status === "needs_attention" || status === "waiting_approval" ? AlertTriangle : Clock;
  return (
    <span className={`activityBadge ${status}`}>
      <Icon size={12} className={status === "running" || status === "thinking" || status === "planning" ? "spin" : ""} />
      {activityLabel(status)}
    </span>
  );
}

function RightInspector({
  activeTab,
  onTab,
  approvals,
  commands,
  diff,
  terminalFallback,
  memories,
  session,
  selectedServer,
  userId,
  sessionId,
  agentStatus,
  latestCommand,
  onApprovalChanged,
  onApprovalResult,
  onApprovalRunning,
  onApprovalDecision,
  onUsePrompt
}: {
  activeTab: InspectorTab;
  onTab: (tab: InspectorTab) => void;
  approvals: ApprovalRequest[];
  commands: CommandRunRecord[];
  diff: string;
  terminalFallback: string;
  memories: MemoryItem[];
  session: SessionRecord | null;
  selectedServer: ServerInventoryRecord | null;
  userId: string;
  sessionId: string;
  agentStatus: AgentActivityStatus;
  latestCommand: CommandRunRecord | null;
  onApprovalChanged: () => void;
  onApprovalResult: (output: string) => void;
  onApprovalRunning: () => void;
  onApprovalDecision: (message: string, output?: string) => void;
  onUsePrompt: (prompt: string) => void;
}) {
  const tabs: Array<[InspectorTab, string]> = [
    ["approval", "Подтверждение"],
    ["terminal", "Терминал"],
    ["diff", "Diff"],
    ["logs", "Логи"],
    ["memory", "Память"],
    ["runbook", "Runbook"]
  ];
  return (
    <aside className="rightInspector">
      <header className="inspectorHeader">
        <div>
          <div className="sectionTitle">Инспектор</div>
          <ActivityBadge status={agentStatus} />
        </div>
        {latestCommand ? <span className={`metaBadge ${toneForStatus(latestCommand.status)}`}>cmd {statusLabel(latestCommand.status)}</span> : null}
      </header>
      <div className="inspectorTabs">
        {tabs.map(([tab, label]) => (
          <button className={activeTab === tab ? "active" : ""} onClick={() => onTab(tab)} key={tab}>
            {label}
          </button>
        ))}
      </div>
      <div className="inspectorScroll">
        {activeTab === "approval" ? (
          <ApprovalTab
            approvals={approvals}
            userId={userId}
            sessionId={sessionId}
            onChanged={onApprovalChanged}
            onResult={onApprovalResult}
            onRunning={onApprovalRunning}
            onDecision={onApprovalDecision}
          />
        ) : null}
        {activeTab === "terminal" ? <TerminalTab commands={commands} terminalFallback={terminalFallback} /> : null}
        {activeTab === "diff" ? <DiffTab diff={diff} approvals={approvals} /> : null}
        {activeTab === "logs" ? <LogsTab commands={commands} sessionId={sessionId} /> : null}
        {activeTab === "memory" ? <MemoryTab memories={memories} session={session} selectedServer={selectedServer} commands={commands} /> : null}
        {activeTab === "runbook" ? <RunbookTab memories={memories} onUsePrompt={onUsePrompt} /> : null}
      </div>
    </aside>
  );
}

function ApprovalTab({
  approvals,
  userId,
  sessionId,
  onChanged,
  onResult,
  onRunning,
  onDecision
}: {
  approvals: ApprovalRequest[];
  userId: string;
  sessionId: string;
  onChanged: () => void;
  onResult: (output: string) => void;
  onRunning: () => void;
  onDecision: (message: string, output?: string) => void;
}) {
  const [phrases, setPhrases] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const [cleaning, setCleaning] = useState(false);
  if (approvals.length === 0) {
    return (
      <section className="inspectorEmpty">
        <ShieldAlert size={18} />
        <strong>Подтверждение не требуется</strong>
        <p>Когда агент запросит WRITE, INSTALL, DEPLOY или опасное действие, approval появится здесь.</p>
        <button
          className="compactButton"
          disabled={cleaning}
          onClick={async () => {
            setCleaning(true);
            try {
              const result = await cleanupApprovals({ userId, excludeSessionId: sessionId, olderThanMinutes: 5 });
              onDecision(result.cleaned > 0 ? `Очистил зависшие approvals: ${result.cleaned}.` : "Зависших approvals не найдено.");
              onChanged();
            } finally {
              setCleaning(false);
            }
          }}
        >
          Очистить зависшие
        </button>
      </section>
    );
  }
  return (
    <div className="inspectorStack">
      {approvals.map((approval) => {
        const presentation = presentApproval(approval);
        const dangerous = presentation.riskTone === "danger";
        return (
          <article className={`approvalCard ${dangerous ? "danger" : ""}`} key={approval.id}>
            <header>
              <div>
                <div className="sectionTitle">Нужно подтверждение</div>
                <h3>{presentation.title}</h3>
              </div>
              <span className={`riskBadge ${presentation.riskTone}`}>{presentation.riskLabel}</span>
            </header>
            <dl className="detailList">
              <div><dt>Target</dt><dd>{presentation.target || "target текущей сессии"}</dd></div>
              <div><dt>Действие</dt><dd>{presentation.action}</dd></div>
              <div><dt>Причина</dt><dd>{presentation.reason}</dd></div>
              <div><dt>Влияние</dt><dd>{impactForRisk(approval.risk_level)}</dd></div>
              <div><dt>Откат</dt><dd>{rollbackHint(approval.risk_level)}</dd></div>
            </dl>
            <div className="codeBlock">
              <div className="codeHeader">
                <span>Команда</span>
                <button title="Скопировать команду" onClick={() => void navigator.clipboard?.writeText(presentation.command)}>
                  <Copy size={13} />
                </button>
              </div>
              <pre>{presentation.command || "Превью команды недоступно."}</pre>
            </div>
            {needsSudoSecret(presentation.command) ? (
              <SudoSecretPrompt
                userId={userId}
                sshTarget={presentation.target || extractHost(presentation.command)}
                onDecision={onDecision}
              />
            ) : null}
            {presentation.diff ? <div className="codeBlock"><div className="codeHeader">Планируемый diff</div><pre>{presentation.diff}</pre></div> : null}
            {dangerous || presentation.strongConfirmationPhrase ? (
              <label>
                Подтверждение вводом
                <input
                  value={phrases[approval.id] ?? ""}
                  onChange={(event) => setPhrases({ ...phrases, [approval.id]: event.target.value })}
                  placeholder={presentation.strongConfirmationPhrase ?? `Введите ${approval.risk_level}`}
                />
              </label>
            ) : null}
            <div className="approvalActions">
              <button
                onClick={async () => {
                  await decideApproval(approval.id, userId, false);
                  onDecision("Действие отклонено. Ничего не выполнялось.");
                  onChanged();
                }}
              >
                Отклонить
              </button>
              <button
                disabled={Boolean(running[approval.id])}
                onClick={async () => {
                  setRunning({ ...running, [approval.id]: true });
                  onRunning();
                  try {
                    const result = await decideApproval(approval.id, userId, true, phrases[approval.id]);
                    const output = String(result?.output ?? result?.error ?? JSON.stringify(result, null, 2));
                    onResult(output);
                    onDecision(typeof result?.message === "string" ? result.message : "Подтверждение принято. Действие выполнено.", output);
                    onChanged();
                  } finally {
                    setRunning((items) => ({ ...items, [approval.id]: false }));
                  }
                }}
              >
                {running[approval.id] ? "Выполняется..." : "Подтвердить и запустить"}
              </button>
              <button onClick={() => void navigator.clipboard?.writeText(presentation.command)}>Копировать</button>
              <button>Dry-run если можно</button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

function TerminalTab({ commands, terminalFallback }: { commands: CommandRunRecord[]; terminalFallback: string }) {
  const [filter, setFilter] = useState("all");
  const visible = commands.filter((command) => {
    if (filter === "stdout") return Boolean(command.stdout);
    if (filter === "stderr") return Boolean(command.stderr);
    if (filter === "errors") return isFailure(command.status) || Boolean(command.stderr);
    return true;
  });
  if (visible.length === 0 && terminalFallback) {
    return <div className="codeBlock"><div className="codeHeader">Последний вывод</div><pre>{terminalFallback}</pre></div>;
  }
  return (
    <div className="inspectorStack">
      <div className="filterRow">
        {["all", "stdout", "stderr", "errors"].map((item) => (
          <button className={filter === item ? "active" : ""} onClick={() => setFilter(item)} key={item}>{filterLabel(item)}</button>
        ))}
      </div>
      {visible.length === 0 ? <p className="muted">Запусков команд пока нет.</p> : null}
      {visible.map((command, index) => (
        <CommandRunCard command={command} index={index} key={`${command.started_at ?? index}-${command.command}`} />
      ))}
    </div>
  );
}

function SudoSecretPrompt({ userId, sshTarget, onDecision }: { userId: string; sshTarget: string; onDecision: (message: string) => void }) {
  const [password, setPassword] = useState("");
  const [configured, setConfigured] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!sshTarget) return;
    fetchServerSecretStatus(userId, sshTarget)
      .then((status) => {
        setConfigured(status.sudoPasswordConfigured);
        setWarning(status.warning ?? null);
      })
      .catch(() => {
        setConfigured(false);
        setWarning(null);
      });
  }, [sshTarget, userId]);

  if (!sshTarget) return null;

  async function save() {
    if (!password) return;
    setSaving(true);
    try {
      const status = await saveServerSudoPassword({ userId, sshTarget, password });
      setPassword("");
      setConfigured(status.sudoPasswordConfigured);
      setWarning(status.warning ?? null);
      onDecision(`Sudo-пароль сохранён для ${sshTarget}. Теперь можно подтвердить и запустить команду.`);
    } catch (error) {
      onDecision(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="secretBox">
      <div className="panelTitle">Нужен sudo-пароль</div>
      <p className="muted">
        Эта SSH-команда использует `sudo`. Пароль вводится здесь, не отправляется в чат и не показывается агенту. При выполнении он будет передан только в stdin для `sudo -S`.
      </p>
      <span className={`sessionBadge ${configured ? "ok" : "warn"}`}>{configured ? "sudo-пароль уже сохранён" : "sudo-пароль не задан"}</span>
      {warning ? <p className="muted">{warning}</p> : null}
      <label>
        Sudo password для {sshTarget}
        <input
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="Введите sudo-пароль"
          autoComplete="new-password"
        />
      </label>
      <button className="compactButton" disabled={saving || !password} onClick={save}>
        {saving ? "Сохраняю..." : "Сохранить пароль для этого сервера"}
      </button>
    </section>
  );
}

function CommandRunCard({ command, index }: { command: CommandRunRecord; index: number }) {
  return (
    <article className="commandCard">
      <header>
        <strong>Запуск команды #{index + 1}</strong>
        <span className={`metaBadge ${toneForStatus(command.status)}`}>{statusLabel(command.status)}</span>
      </header>
      <dl className="commandMeta">
        <div><dt>Риск</dt><dd>{command.risk_level}</dd></div>
        <div><dt>Target</dt><dd>{extractHost(command.command) || command.tool_name}</dd></div>
        <div><dt>Exit</dt><dd>{command.exit_code ?? "н/д"}</dd></div>
        <div><dt>Время</dt><dd>{durationLabel(command)}</dd></div>
      </dl>
      <details>
        <summary>Команда</summary>
        <pre>{command.command}</pre>
      </details>
      {command.stdout ? <div className="codeBlock"><div className="codeHeader"><span>stdout</span><button onClick={() => void navigator.clipboard?.writeText(command.stdout ?? "")}><Copy size={13} /></button></div><pre>{command.stdout}</pre></div> : null}
      {command.stderr ? <div className="codeBlock error"><div className="codeHeader"><span>stderr</span><button onClick={() => void navigator.clipboard?.writeText(command.stderr ?? "")}><Copy size={13} /></button></div><pre>{command.stderr}</pre></div> : null}
      <div className="chipRow">
        <button className="chipButton">Повторить</button>
        <button className="chipButton">Повторить с правкой</button>
        <button className="chipButton">Объяснить ошибку</button>
      </div>
    </article>
  );
}

function DiffTab({ diff, approvals }: { diff: string; approvals: ApprovalRequest[] }) {
  const approvalDiff = approvals.map((approval) => presentApproval(approval).diff).find(Boolean);
  return <div className="codeBlock"><div className="codeHeader">Diff</div><pre>{diff || approvalDiff || "Diff к этой сессии пока не прикреплен."}</pre></div>;
}

function LogsTab({ commands, sessionId }: { commands: CommandRunRecord[]; sessionId: string }) {
  const [filter, setFilter] = useState("all");
  const visible = commands.filter((command) => filter === "all" || (filter === "failed" ? isFailure(command.status) : filter === "success" ? isSuccess(command.status) : command.status.includes(filter)));
  return (
    <div className="inspectorStack">
      <div className="filterRow">
        {["all", "success", "failed", "approval", "errors"].map((item) => (
          <button className={filter === item ? "active" : ""} onClick={() => setFilter(item)} key={item}>{filterLabel(item)}</button>
        ))}
      </div>
      {visible.length === 0 ? <p className="muted">Подходящих записей нет.</p> : null}
      {visible.map((command, index) => (
        <article className="logItem" key={`${command.started_at ?? index}-${command.command}`}>
          <span className={`timelineDot ${toneForStatus(command.status)}`} />
          <div>
            <strong>{commandTitle(command)}</strong>
            <p>{sessionId ? shortSessionId(sessionId) : "сессия"} · {extractHost(command.command) || command.tool_name} · exit {command.exit_code ?? "н/д"}</p>
            <small>{command.started_at ? formatDate(command.started_at) : "время недоступно"}</small>
          </div>
        </article>
      ))}
    </div>
  );
}

function MemoryTab({ memories, session, selectedServer, commands }: { memories: MemoryItem[]; session: SessionRecord | null; selectedServer: ServerInventoryRecord | null; commands: CommandRunRecord[] }) {
  return (
    <div className="inspectorStack">
      <section className="memoryContext">
        <div className="sectionTitle">Контекст агента</div>
        <dl className="detailList">
          <div><dt>Сервер</dt><dd>{selectedServer ? serverLabel(selectedServer) : "нет"}</dd></div>
          <div><dt>Проект</dt><dd>{session?.project_id ?? "нет"}</dd></div>
          <div><dt>Сводка</dt><dd>{session?.title ?? "Сводки пока нет"}</dd></div>
          <div><dt>Команды</dt><dd>{commands.length}</dd></div>
          <div><dt>task_state</dt><dd>{session?.task_state ? "есть" : "пусто"}</dd></div>
        </dl>
      </section>
      {memories.length === 0 ? <p className="muted">Для этой сессии memory items пока нет.</p> : null}
      {memories.map((item, index) => (
        <article className="memoryItem" key={`${item.kind}-${index}`}>
          <strong>{item.kind}</strong>
          <p>{item.content}</p>
          <small>Источник: {String(item.metadata?.source ?? item.scope)}</small>
          <div className="chipRow">
            <button className="chipButton">Править</button>
            <button className="chipButton">Забыть</button>
            <button className="chipButton">Закрепить</button>
          </div>
        </article>
      ))}
    </div>
  );
}

function RunbookTab({ memories, onUsePrompt }: { memories: MemoryItem[]; onUsePrompt: (prompt: string) => void }) {
  const runbooks = memories.filter((item) => item.kind === "deployment_runbook");
  if (runbooks.length === 0) {
    return (
      <section className="inspectorEmpty">
        <FileText size={18} />
        <strong>Runbooks пока нет</strong>
        <button className="compactButton" onClick={() => onUsePrompt("Создай runbook из этой сессии: шаги, проверки, rollback и approvals.")}>Создать из сессии</button>
      </section>
    );
  }
  return (
    <div className="inspectorStack">
      {runbooks.map((item, index) => (
        <article className="runbookItem" key={`${item.kind}-${index}`}>
          <header>
            <strong>{String(item.metadata?.app ?? "Deployment runbook")}</strong>
            <span className="metaBadge">{statusLabel(String(item.metadata?.status ?? "ready"))}</span>
          </header>
          <p>{String(item.metadata?.host ?? "текущий target")}</p>
          <pre>{compactRunbook(item.content)}</pre>
          <div className="chipRow">
            <button className="chipButton">Открыть</button>
            <button className="chipButton">Запустить с approval</button>
            <button className="chipButton">Править</button>
            <button className="chipButton">Экспорт</button>
          </div>
        </article>
      ))}
    </div>
  );
}

function CommandPalette({ onClose, onPick }: { onClose: () => void; onPick: (prompt?: string, tab?: InspectorTab) => void }) {
  const commands: Array<{ label: string; prompt?: string; tab?: InspectorTab }> = [
    { label: "аудит сервера", prompt: "Сделай read-only аудит выбранного сервера: disk, memory, uptime, docker, security basics." },
    { label: "проверить Docker", prompt: "Проверь Docker и Compose на выбранном target read-only." },
    { label: "деплой проекта", prompt: "Подготовь безопасный deploy plan для активного проекта с approvals." },
    { label: "создать nginx config", prompt: "Создай план nginx config с diff и approval перед записью." },
    { label: "анализ логов", prompt: "Проанализируй последние логи и выдели ошибки.", tab: "logs" },
    { label: "сгенерировать GitLab CI", prompt: "Сгенерируй GitLab CI для активного проекта." },
    { label: "очистить диск", prompt: "Подготовь безопасный cleanup disk plan, сначала только read-only анализ." },
    { label: "rollback деплоя", prompt: "Подготовь rollback plan для последнего деплоя." },
    { label: "сохранить runbook", tab: "runbook" },
    { label: "открыть approvals", tab: "approval" },
    { label: "открыть терминал", tab: "terminal" },
    { label: "открыть память", tab: "memory" }
  ];
  return (
    <div className="paletteOverlay" role="dialog" aria-modal="true" onMouseDown={onClose}>
      <section className="commandPalette" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <Search size={15} />
          <span>Палитра команд</span>
          <kbd>Ctrl K</kbd>
        </header>
        <div>
          {commands.map((command) => (
            <button key={command.label} onClick={() => onPick(command.prompt, command.tab)}>
              <Zap size={14} />
              {command.label}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function activeTargetState(session: SessionRecord | null) {
  const taskState = isRecord(session?.task_state) ? session?.task_state : {};
  const environment = stringValue(taskState.active_target_environment);
  const name = stringValue(taskState.active_target_name);
  const host = stringValue(taskState.active_target_host);
  const path = stringValue(taskState.active_target_path);
  const label = [environment || name, host, path].filter(Boolean).join(" · ");
  return {
    label,
    selectionRequired: Boolean(taskState.target_selection_required)
  };
}

function normalizeAgentStatus(status: string, approvals: ApprovalRequest[], commands: CommandRunRecord[]): AgentActivityStatus {
  if (approvals.some((approval) => approval.status === "pending")) return "waiting_approval";
  const latest = commands[0];
  if (latest?.status === "queued") return "queued";
  if (latest?.status === "running") return "running";
  if (status === "streaming") return "thinking";
  if (status === "running_command") return "running";
  if (status === "waiting_for_approval" || status === "waiting_approval") return "waiting_approval";
  if (status === "queued") return "queued";
  if (status === "running") return "running";
  if (status === "verifying") return "verifying";
  if (status === "summarizing") return "summarizing";
  if (status === "planning") return "planning";
  if (status === "error" || status === "failed") return "failed";
  if (latest && isFailure(latest.status)) return "needs_attention";
  if (status === "done") return latest && isFailure(latest.status) ? "needs_attention" : "done";
  return "idle";
}

function deriveResultStatus(status: string, approvals: ApprovalRequest[], commands: CommandRunRecord[]) {
  if (status === "error" || commands.some((command) => isFailure(command.status))) return "needs_attention";
  if (approvals.some((approval) => approval.status === "pending")) return "waiting_approval";
  if (commands.length > 0 && commands.every((command) => isSuccess(command.status))) return "ok";
  if (status === "done") return "ok";
  return "unknown";
}

function buildTaskSummary(
  session: SessionRecord | null,
  selectedServer: ServerInventoryRecord | null,
  targetLabel: string,
  agentStatus: AgentActivityStatus,
  resultStatus: string,
  commands: CommandRunRecord[],
  approvals: ApprovalRequest[]
) {
  const failedCommands = commands.filter((command) => isFailure(command.status));
  const execution = executionStatus(agentStatus);
  const result = resultStatus === "needs_attention" ? "needs_attention" : resultStatus === "waiting_approval" ? "pending_approval" : resultStatus;
  return {
    title: session?.title || "Активная DevOps-задача",
    execution,
    result,
    executionTone: toneForStatus(execution),
    resultTone: resultStatus === "needs_attention" ? "warn" : resultStatus === "ok" ? "ok" : "muted",
    display:
      execution === "completed" && resultStatus === "needs_attention"
        ? "Завершено с предупреждениями"
        : agentStatus === "waiting_approval"
          ? "Ожидает подтверждения"
          : agentStatus === "failed"
            ? "Ошибка"
            : agentStatus === "done"
              ? "Завершено"
              : agentStatus === "idle"
                ? "Готово"
                : "Выполняется",
    target: targetLabel || (selectedServer ? serverLabel(selectedServer) : "target не выбран"),
    risk: approvals[0]?.risk_level ?? commands[0]?.risk_level ?? "READ_ONLY заглушка",
    shortFindings:
      failedCommands.length > 0
        ? `${failedCommands.length} запуск команды требует внимания. Успешная сводка и упавшая команда показаны отдельно.`
        : commands.length > 0
          ? `В этой сессии записано команд: ${commands.length}.`
          : "Запусков команд пока нет. Console прикрепит сюда stdout, stderr, diff и approvals.",
    nextAction:
      approvals.length > 0
        ? "Проверить pending approval"
        : failedCommands.length > 0
          ? "Открыть терминал и stderr"
          : agentStatus === "idle"
            ? "Отправить задачу"
            : "Следить за текущей операцией"
  };
}

function executionStatus(status: AgentActivityStatus) {
  if (status === "done" || status === "needs_attention") return "completed";
  if (status === "failed") return "failed";
  if (status === "waiting_approval") return "waiting_approval";
  if (["thinking", "planning", "queued", "running", "verifying", "summarizing"].includes(status)) return "running";
  return "idle";
}

function buildCompactSteps(agentStatus: AgentActivityStatus, approvals: ApprovalRequest[], commands: CommandRunRecord[]) {
  const hasCommand = commands.length > 0;
  const failed = commands.some((command) => isFailure(command.status));
  const successful = commands.some((command) => isSuccess(command.status));
  const pendingApproval = approvals.some((approval) => approval.status === "pending");
  return [
    { title: "Наблюдение", description: "Задача принята", status: hasCommand || agentStatus !== "idle" ? "success" : "pending", tab: "logs" as InspectorTab },
    { title: "Анализ", description: activityLabel(agentStatus), status: agentStatus === "thinking" || agentStatus === "planning" ? "running" : agentStatus === "idle" ? "pending" : "success", tab: "memory" as InspectorTab },
    { title: "План", description: "Target и риск", status: pendingApproval || hasCommand ? "success" : agentStatus === "planning" ? "running" : "pending", tab: "memory" as InspectorTab },
    { title: "Подтверждение", description: pendingApproval ? "Нужно решение оператора" : "Подтверждение не нужно", status: pendingApproval ? "warning" : "success", tab: "approval" as InspectorTab },
    { title: "Запуск", description: hasCommand ? commandTitle(commands[0]!) : "Команд пока нет", status: agentStatus === "running" || agentStatus === "queued" ? "running" : failed ? "error" : successful ? "success" : "pending", tab: "terminal" as InspectorTab },
    { title: "Проверка", description: failed ? "stderr требует проверки" : successful ? "результат получен" : "ожидание", status: failed ? "warning" : successful ? "success" : "pending", tab: "terminal" as InspectorTab },
    { title: "Финиш", description: failed ? "нужно внимание" : agentStatus === "done" ? "завершено" : "открыто", status: failed ? "warning" : agentStatus === "done" ? "success" : "pending", tab: "logs" as InspectorTab }
  ];
}

function buildStatusDots(providers: ModelProviderInfo[], commands: CommandRunRecord[], status: string) {
  const hasModel = providers.length > 0;
  const latest = commands[0];
  return [
    { label: "API", tone: status === "error" ? "error" : "ok" },
    { label: "Ollama", tone: hasModel ? "ok" : "warn" },
    { label: "Redis", tone: "muted" },
    { label: "Postgres", tone: "muted" },
    { label: "Worker", tone: latest?.status === "running" || latest?.status === "queued" ? "warn" : "ok" }
  ] as Array<{ label: string; tone: "ok" | "warn" | "error" | "muted" }>;
}

function riskModeLabel(mode: RiskMode) {
  if (mode === "Safe") return "Безопасный";
  if (mode === "Operator") return "Оператор";
  return "Админ";
}

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    idle: "ожидает",
    running: "выполняется",
    queued: "в очереди",
    completed: "завершено",
    done: "готово",
    failed: "ошибка",
    error: "ошибка",
    ok: "ok",
    unknown: "неизвестно",
    needs_attention: "нужно внимание",
    waiting_approval: "ждет approval",
    waiting_for_approval: "ждет approval",
    pending_approval: "ждет approval",
    pending: "ожидает",
    success: "успех",
    succeeded: "успех",
    ready: "готово"
  };
  return labels[status] ?? status;
}

function filterLabel(filter: string) {
  const labels: Record<string, string> = {
    all: "все",
    stdout: "stdout",
    stderr: "stderr",
    errors: "ошибки",
    success: "успешные",
    failed: "ошибки",
    approval: "approvals"
  };
  return labels[filter] ?? filter;
}

function activityLabel(status: AgentActivityStatus) {
  const labels: Record<AgentActivityStatus, string> = {
    idle: "ожидает",
    thinking: "думает",
    planning: "планирует",
    waiting_approval: "ждет approval",
    queued: "в очереди",
    running: "выполняет",
    verifying: "проверяет",
    summarizing: "сводит итог",
    done: "готово",
    failed: "ошибка",
    needs_attention: "нужно внимание"
  };
  return labels[status];
}

function activityPlaceholder(status: AgentActivityStatus) {
  if (status === "thinking") return "Понимаю задачу, проверяю выбранный target и доступные tools...";
  if (status === "planning") return "Строю безопасный план выполнения...";
  if (status === "running") return "Выполняю command run. Подробности справа в терминале.";
  if (status === "waiting_approval") return "Нужно подтверждение оператора. Подробности справа в Approval.";
  if (status === "queued") return "Команда поставлена в очередь worker.";
  if (status === "verifying") return "Проверяю результат выполнения...";
  if (status === "summarizing") return "Собираю итог и следующий шаг...";
  return "";
}

function messageStatus(_message: ChatItem, index: number, length: number): AgentActivityStatus {
  return index === length - 1 ? "thinking" : "done";
}

function toneForStatus(status: string) {
  if (isFailure(status)) return "error";
  if (status === "waiting_approval" || status === "waiting_for_approval" || status === "needs_attention") return "warn";
  if (isSuccess(status) || status === "completed") return "ok";
  if (status === "running" || status === "queued") return "warn";
  return "muted";
}

function isFailure(status?: string | null) {
  return /failed|error|timed_out|timeout|rejected|needs_attention/i.test(status ?? "");
}

function isSuccess(status?: string | null) {
  return /succeeded|success|done|completed|approved/i.test(status ?? "");
}

function commandTitle(command: CommandRunRecord) {
  const raw = command.command.trim();
  if (!raw) return command.tool_name || "Команда";
  if (/ssh\b/i.test(raw)) return "SSH-команда";
  if (/docker compose/i.test(raw)) return "Docker Compose команда";
  if (/docker\b/i.test(raw)) return "Docker-команда";
  if (/apt-get|dnf|yum|apk/i.test(raw)) return "Команда пакетного менеджера";
  return raw.split(/\s+/).slice(0, 4).join(" ");
}

function durationLabel(command: CommandRunRecord) {
  if (!command.started_at || !command.finished_at) return "н/д";
  const ms = new Date(command.finished_at).getTime() - new Date(command.started_at).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "н/д";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function extractHost(command: string) {
  const match = command.match(/\bssh(?:\s+-\S+(?:\s+\S+)*)*\s+'?([^'\s]+)'?/i);
  return match?.[1] ?? "";
}

function needsSudoSecret(command: string) {
  return /\bssh\b/i.test(command) && /(^|[;&|]\s*)sudo(\s|$)/i.test(command);
}

function impactForRisk(risk: string) {
  if (["INSTALL", "DEPLOY"].includes(risk)) return "Меняет состояние сервера и может запускать или обновлять сервисы.";
  if (["WRITE", "CREATE", "EDIT"].includes(risk)) return "Записывает файлы или меняет конфигурацию.";
  if (["DELETE", "DESTRUCTIVE", "DANGEROUS"].includes(risk)) return "Потенциально разрушительное действие. Нужно явное подтверждение.";
  if (risk === "SECRET_ACCESS") return "Может раскрыть чувствительные данные. Внимательно проверьте команду.";
  return "Read-only или низкорисковое действие.";
}

function rollbackHint(risk: string) {
  if (risk === "INSTALL") return "Удалить установленные пакеты и при необходимости выключить сервисы.";
  if (risk === "DEPLOY") return "Использовать rollback-команду из runbook или прежнее compose/release состояние.";
  if (["WRITE", "CREATE", "EDIT"].includes(risk)) return "Восстановить прежнее содержимое файла из diff или backup.";
  if (["DELETE", "DESTRUCTIVE", "DANGEROUS"].includes(risk)) return "Откат может быть невозможен без backup.";
  return "Для read-only действий не требуется.";
}

function compactRunbook(content: string) {
  const lines = content.split("\n");
  const keep = lines.filter((line) => /^- (host|install_dir|compose_project|url|status|docker compose|curl)|^Deployment runbook|^Rollback commands|^Verify commands/i.test(line));
  return (keep.length ? keep : lines).slice(0, 12).join("\n");
}

function normalizeModelSelection(current: ModelSettingsValue, providers: ModelProviderInfo[]): ModelSettingsValue {
  if (providers.length === 0) return current;
  const preferredProvider =
    providers.find((provider) => provider.name === current.provider) ??
    providers.find((provider) => provider.name === "local") ??
    providers[0]!;
  const preferredModel =
    preferredProvider.models.find((model) => model.id === current.model) ??
    preferredProvider.models.find((model) => model.id === "devops-qwen36") ??
    preferredProvider.models[0];
  return {
    provider: preferredProvider.name,
    model: preferredModel?.id ?? ""
  };
}

function readSavedModelSettings(): ModelSettingsValue {
  const fallback = DEFAULT_MODEL_SETTINGS;
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(MODEL_SETTINGS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<ModelSettingsValue>;
    if (typeof parsed.provider !== "string" || typeof parsed.model !== "string") return fallback;
    return {
      provider: parsed.provider,
      model: parsed.model
    };
  } catch {
    return fallback;
  }
}

function writeSavedModelSettings(value: ModelSettingsValue) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MODEL_SETTINGS_STORAGE_KEY, JSON.stringify(value));
  } catch {
    // localStorage is a UI preference cache; failed writes should not block chat usage.
  }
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

function selectedServerPayload(server: ServerInventoryRecord) {
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    username: server.username ?? null,
    sshCommand: server.ssh_command ?? serverSshCommand(server)
  };
}

function projectIdFromUrl() {
  return new URL(window.location.href).searchParams.get(PROJECT_QUERY_PARAM) ?? "";
}

function environmentOptions(message: ChatItem) {
  const options = message.metadata?.targetOptions;
  if (!Array.isArray(options)) return [];
  return options.filter((item): item is EnvironmentOption => typeof item === "object" && item !== null);
}

function toChatItem(message: SessionMessage): ChatItem {
  return { role: message.role, content: message.content, metadata: message.metadata };
}

function isVisibleChatMessage(message: SessionMessage) {
  return message.role !== "system" && message.role !== "tool";
}

function approvalFromToolResult(result: any): ApprovalRequest {
  return {
    id: String(result.approvalId),
    command_run_id: result.commandRunId,
    risk_level: String(result.risk ?? "WRITE"),
    reason: String(result.preview?.reason ?? result.error ?? "Action requires approval"),
    status: "pending",
    payload: {
      tool: inferToolFromPreview(result),
      command: result.preview?.command,
      preview: result.preview
    }
  };
}

function inferToolFromPreview(result: any) {
  const command = String(result.preview?.command ?? "");
  if (command.startsWith("filesystem ")) return "filesystem";
  if (command.startsWith("ssh ")) return "ssh";
  if (command.startsWith("docker ")) return "docker";
  if (command.startsWith("git ")) return "git";
  return undefined;
}

function newSessionId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (char) =>
    (Number(char) ^ ((Math.random() * 16) >> (Number(char) / 4))).toString(16)
  );
}

function shortSessionId(sessionId: string) {
  return `${sessionId.slice(0, 8)}...${sessionId.slice(-4)}`;
}

function sessionOptionTitle(session: SessionRecord) {
  const meta = readSessionMeta()[session.id];
  return compactSessionTitle(meta?.title || meaningfulSessionTitle(session) || shortSessionId(session.id), 56);
}

function rememberSessionTitle(sessionId: string, message: string) {
  const title = titleFromChatText(message);
  if (!title) return;
  const meta = readSessionMeta();
  const current = meta[sessionId];
  if (current?.title) return;
  meta[sessionId] = { ...current, title, updatedAt: new Date().toISOString() };
  writeSessionMeta(meta);
}

function meaningfulSessionTitle(session: SessionRecord) {
  const title = stringValue(session.title);
  if (title && !looksLikeGeneratedTitle(title)) return title;
  const taskState = isRecord(session.task_state) ? session.task_state : {};
  return stringValue(taskState.last_user_intent) || stringValue(taskState.workflow_title);
}

function titleFromChatText(value: string) {
  const cleaned = value
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? compactSessionTitle(cleaned, 72) : "";
}

function compactSessionTitle(value: string, limit: number) {
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1).trim()}…` : cleaned;
}

function looksLikeGeneratedTitle(value: string) {
  const normalized = value.trim();
  return /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(normalized) || /^session[-_\s]?[0-9a-f-]{8,}$/i.test(normalized);
}

function readSessionMeta(): Record<string, SessionMeta> {
  try {
    const raw = window.localStorage.getItem(SESSION_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return isRecord(parsed) ? (parsed as Record<string, SessionMeta>) : {};
  } catch {
    return {};
  }
}

function writeSessionMeta(meta: Record<string, SessionMeta>) {
  try {
    window.localStorage.setItem(SESSION_META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Local metadata only improves navigation labels; backend session state stays authoritative.
  }
}

function attachPendingApproval(items: ChatItem[], approval: ApprovalRequest) {
  if (items.some((item) => item.approval?.id === approval.id && !item.resolved)) return items;
  let lastAssistantIndex = -1;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (items[index]?.role === "assistant") {
      lastAssistantIndex = index;
      break;
    }
  }
  if (lastAssistantIndex >= 0) {
    return items.map((item, index) => (index === lastAssistantIndex ? { ...item, approval } : item));
  }
  return [
    ...items,
    {
      role: "assistant",
      content: "Нужно подтверждение прямо перед выполнением действия. Подтвердите или отклоните действие в карточке ниже.",
      approval
    }
  ];
}

function readLocalSessionMessages(sessionId: string): ChatItem[] {
  try {
    const raw = window.localStorage.getItem(`${SESSION_MESSAGES_PREFIX}${sessionId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as ChatItem[];
    return Array.isArray(parsed) ? parsed.filter((message) => message.role !== "tool" && message.role !== "system") : [];
  } catch {
    return [];
  }
}

function writeLocalSessionMessages(sessionId: string, messages: ChatItem[]) {
  try {
    window.localStorage.setItem(`${SESSION_MESSAGES_PREFIX}${sessionId}`, JSON.stringify(messages.slice(-100)));
  } catch {
    // Browser storage is a convenience cache; backend session memory remains authoritative.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}
