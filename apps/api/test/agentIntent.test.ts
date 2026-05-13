import { describe, expect, it } from "vitest";
import type { ToolCallRequest } from "@devops-agent/shared";
import { AgentCore } from "../src/agent/agentCore.js";

type IntentProbe = {
  detectToolIntent(message: string, history?: { role: string; content: string }[], projectProfile?: any, projectTarget?: any): Omit<ToolCallRequest, "sessionId" | "userId"> | null;
  resolveToolIntent(message: string, input: any, snapshot: any, projectProfile?: any, projectTarget?: any): Promise<Omit<ToolCallRequest, "sessionId" | "userId"> | null>;
  resolveProjectTarget(message: string, projectProfile?: any, sessionTaskState?: Record<string, unknown>): { target: any; selectionRequired: boolean; options: any[] };
  selectedServerContext(server?: { host: string; username?: string | null; port?: number }): { role: string; content: string } | null;
};

function fakeLlm(json: unknown) {
  return {
    complete: async () => (typeof json === "string" ? json : JSON.stringify(json)),
    stream: async function* () {},
    streamChat: async function* () {},
    list: async () => []
  };
}

describe("agent tool intent detection", () => {
  it("does not execute tools for capability or architecture questions", async () => {
    const core = new AgentCore(fakeLlm({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "uses", command: "docker compose up -d" }
    }) as any) as unknown as IntentProbe;
    const question = "смотри, у меня есть только гитхаб с репозиторием сайта, я могу тебе дать доступы к виртуальным машинам что бы ты сам установил гитлаб дженкинс и все остальное для того чтобы ci/cd pipeline заработал. ты сможешь это сделать?";

    expect(core.detectToolIntent(question, [{ role: "user", content: "ssh uses" }])).toBeNull();
    await expect(
      core.resolveToolIntent(
        question,
        { sessionId: "00000000-0000-0000-0000-000000000001", userId: "00000000-0000-0000-0000-000000000001" },
        { messages: [{ role: "user", content: "ssh uses" }], commands: [], session: null }
      )
    ).resolves.toBeNull();
  });

  it("does not turn general capability chat into file creation", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    expect(core.detectToolIntent("а что ты можешь?")).toBeNull();
  });

  it("does not turn GitLab failure explanations into a new deploy approval", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const history = [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      {
        role: "assistant",
        content: [
          "GitLab deploy завершился с ошибкой.",
          "sudo: a terminal is required to read the password",
          "sudo: a password is required"
        ].join("\n")
      }
    ];

    expect(core.detectToolIntent("почему не установился гитлаб?", history)).toBeNull();
    expect(core.detectToolIntent("не выполняй команду а обьясни мне почему не установился гитлаб", history)).toBeNull();
  });

  it("routes ssh server audit requests to the ssh skill", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("Зайди на сервер ssh test@100.75.157.31 и сделай аудит сервера");
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "server_baseline_audit",
      input: { host: "test@100.75.157.31" }
    });
  });

  it("recognizes arbitrary ssh hosts provided by the operator", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    expect(core.detectToolIntent("ssh deploy@example.internal сделай аудит сервера")).toMatchObject({
      tool: "ssh",
      action: "server_baseline_audit",
      input: { host: "deploy@example.internal" }
    });
    expect(core.detectToolIntent("зайди на сервер ssh root@10.8.0.42:2222 и проверь доступ")).toMatchObject({
      tool: "ssh",
      action: "connect",
      input: { host: "root@10.8.0.42:2222" }
    });
  });

  it("routes generic local server audit to the local security audit skill", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("сделай аудит сервера");
    expect(intent).toMatchObject({
      tool: "security_audit",
      action: "server_baseline_audit"
    });
  });

  it("routes local disk audit to the local security audit skill", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("сделай аудит диска");
    expect(intent).toMatchObject({
      tool: "security_audit",
      action: "disk_usage_audit"
    });
  });

  it("does not inject localhost as a remote ssh context", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    expect(core.selectedServerContext({ host: "localhost", username: "andrej" })).toBeNull();
    expect(core.selectedServerContext({ host: "127.0.0.1", username: "andrej" })).toBeNull();
    expect(core.selectedServerContext({ host: "test.example", username: "deploy" })).toMatchObject({
      role: "system",
      content: "Selected server for this chat: ssh deploy@test.example"
    });
  });

  it("executes a read-only follow-up command instead of inventing an approval", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("дай повторный запрос на подтверждение", [
      {
        role: "assistant",
        content: "Команда: ssh test@100.75.157.31 'docker --version || podman --version'\nПодтвердите действие."
      }
    ]);
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "test@100.75.157.31", command: "docker --version || podman --version" }
    });
  });

  it("replays a quoted ssh approval command without corrupting the host into shell operators", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("повтори команду", [
      {
        role: "assistant",
        content: "Команда: ssh -o BatchMode=yes -o ConnectTimeout=10 'test@100.75.157.31' 'uname -a && docker ps 2>/dev/null || true'\nПодтвердите действие."
      }
    ]);
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host: "test@100.75.157.31",
        command: "uname -a && docker ps 2>/dev/null || true"
      }
    });
  });

  it("uses the recent ssh host for contextual server requests", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("Посмотри какой версии установлен докер на сервере", [
      { role: "user", content: "Зайди на сервер ssh deploy@example.internal и сделай аудит сервера" }
    ]);
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "deploy@example.internal", command: "docker --version" }
    });
  });

  it("prefers a contextual ssh audit over blind command replay for 'try again' follow-ups", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("сейчас попробуй снова зайти на сервер и сделать аудит сервера", [
      {
        role: "assistant",
        content: "Команда: ssh -o BatchMode=yes -o ConnectTimeout=10 'test@100.75.157.31' 'uname -a && docker ps 2>/dev/null || true'\nПодтвердите действие."
      },
      {
        role: "assistant",
        content: [
          "Подключение по SSH к серверу test@100.75.157.31 не установлено (код 255).",
          "",
          "Что видно по текущим данным:",
          "- ssh: connect to host 100.75.157.31 port 22: Connection timed out"
        ].join("\n")
      }
    ]);
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "server_baseline_audit",
      input: { host: "test@100.75.157.31" }
    });
  });

  it("plans GitLab CE installation as a remote SSH deploy instead of local docker compose", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("создай отдельную директорию для гитлаба и там же установи gitlab", [
      { role: "user", content: "Зайди на сервер ssh test@100.75.157.31 и сделай аудит сервера" },
      { role: "assistant", content: "Docker установлен. Docker Compose установлен." }
    ]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.75.157.31");
    expect(String(intent?.input.command)).toContain("/srv/gitlab");
    expect(String(intent?.input.command)).toContain("sudo mkdir -p");
    expect(String(intent?.input.command)).toContain("sudo chown root:root");
    expect(String(intent?.input.command)).toContain("sudo mv \"$compose_tmp\"");
    expect(String(intent?.input.command)).not.toContain("sudo chown -R");
    expect(String(intent?.input.command)).toContain("gitlab/gitlab-ce:");
    expect(String(intent?.input.command)).toContain("sudo docker compose -f");
    expect(String(intent?.input.command)).toContain("docker_or_sudo inspect");
    expect(String(intent?.input.command)).toContain("docker_or_sudo logs");
    expect(String(intent?.input.command)).toContain("prometheus_monitoring['enable'] = false");
    expect(String(intent?.input.command)).toContain("registry['enable'] = false");
    expect(String(intent?.input.command)).toContain("gitlab health wait");
    expect(String(intent?.input.command)).toContain("GITLAB_HEALTH_WAIT");
    expect(String(intent?.input.command)).toContain("GITLAB_HEALTH_WAIT_TIMEOUT_SECONDS=1800");
    expect(String(intent?.input.command)).not.toMatch(/(^|\n|\s)docker compose up -d(\s|$)/);
    expect(intent?.input.summaryKind).toBe("gitlab_deploy");
    expect(String((intent?.input.__approvalPreview as any)?.reason)).toContain("DEPLOY");
  });

  it("does not turn a warning about bare compose into a GitLab follow-up deploy command", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent(
      "Preflight выполнен. Если по результатам проверки установка допустима, продолжай установку GitLab CE в Docker в /srv/gitlab через явный docker-compose.yml и отдельный compose project. Не используй bare docker compose up -d.",
      [
        { role: "user", content: "сервер ssh test@100.75.157.31" },
        {
          role: "assistant",
          content: [
            "Read-only preflight перед деплоем GitLab выполнен.",
            "Docker version 29.4.3",
            "Docker Compose version v5.1.3",
            "Следующий шаг:",
            "- можно подготовить отдельный compose-проект GitLab с явным compose-файлом",
            "- запускать bare `docker compose up -d` без `-f` и project directory нельзя"
          ].join("\n")
        }
      ]
    );
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.75.157.31");
    expect(String(intent?.input.command)).toContain("gitlab/gitlab-ce:17.11.0-ce.0");
    expect(String(intent?.input.command)).toContain('sudo docker compose -f "$install_dir/docker-compose.yml"');
    expect(String(intent?.input.command)).not.toMatch(/^docker compose up -d$/);
  });

  it("routes GitLab preflight follow-up wording to the curated deploy command", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const history = [
      { role: "user", content: "установи гитлаб на сервере ssh test@100.79.174.87" },
      {
        role: "assistant",
        content: [
          "Read-only preflight перед деплоем GitLab на сервере test@100.79.174.87 выполнен.",
          "GITLAB_PREFLIGHT_STATUS=WARN",
          "GITLAB_DISK_AVAILABLE_GB=16",
          "Следующий шаг: можно подготовить отдельный compose-проект GitLab."
        ].join("\n")
      }
    ];
    const intent = core.detectToolIntent(
      "preflight предупреждение принимаю, приступай к следующему шагу и задеплой GitLab на сервер test@100.79.174.87",
      history
    );
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.79.174.87");
    expect(intent?.input.summaryKind).toBe("gitlab_deploy");
    expect(String(intent?.input.command)).toContain("gitlab/gitlab-ce:17.11.0-ce.0");
    expect(String(intent?.input.command)).toContain('sudo docker compose -f "$install_dir/docker-compose.yml"');
    expect(String(intent?.input.command)).not.toContain("gitlab/gitlab-ce:latest");
    expect(String(intent?.input.command)).not.toContain("Then run: cd");
  });

  it("treats install plus health/readiness wording as GitLab deploy, not verify", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("установи GitLab на сервер test@100.79.174.87 в /srv/gitlab и дождись health/readiness", [
      { role: "assistant", content: "Read-only preflight GitLab выполнен.\nGITLAB_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.input.summaryKind).toBe("gitlab_deploy");
    expect(String(intent?.input.command)).toContain("gitlab/gitlab-ce:17.11.0-ce.0");
  });

  it("uses GitLab preflight context for short next-step follow-ups", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      { role: "assistant", content: "Read-only preflight GitLab выполнен.\nGITLAB_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(intent?.input.summaryKind).toBe("gitlab_deploy");
    expect(String(intent?.input.command)).toContain("gitlab/gitlab-ce:17.11.0-ce.0");
  });

  it("keeps GitLab blocked follow-ups in explanation mode until the operator gives explicit override", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      { role: "assistant", content: "Read-only preflight GitLab выполнен.\nGITLAB_PREFLIGHT_STATUS=BLOCK\nGITLAB_DISK_AVAILABLE_GB=7" }
    ]);
    expect(intent?.tool).toBe("shell");
    expect(intent?.action).toBe("run");
    expect(String(intent?.input.command)).toContain("GitLab preflight currently blocks deployment");
    expect(String(intent?.input.command)).toContain("explicit override");
  });

  it("starts remote disk remediation with read-only filesystem analysis", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("зайди на сервер ssh test@100.79.174.87 и разберись с диском, предложи что удалить или как добавить место");
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.79.174.87");
    expect(intent?.input.summaryKind).toBe("disk_remediation_analysis");
    expect(String(intent?.input.command)).toContain("DISK_REMEDIATION_STATUS");
    expect(String(intent?.input.command)).toContain("ROOT_VG_FREE_GB");
    expect(String(intent?.input.command)).toContain("CLEANUP_RECLAIM_ESTIMATE_GB");
  });

  it("continues disk remediation with root expansion when the last analysis recommends it", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      {
        role: "assistant",
        content: [
          "Read-only анализ файловой системы выполнен.",
          "ROOT_FREE_GB=6",
          "ROOT_LV_PATH=/dev/mapper/ubuntu--vg-ubuntu--lv",
          "ROOT_VG_FREE_GB=12",
          "CLEANUP_RECLAIM_ESTIMATE_GB=3",
          "DISK_REMEDIATION_STATUS=EXPAND_ROOT"
        ].join("\n")
      }
    ]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("disk_expand_root");
    expect(String(intent?.input.command)).toContain("lvextend -r -l +100%FREE");
    expect(String(intent?.input.command)).toContain("/dev/mapper/ubuntu--vg-ubuntu--lv");
  });

  it("continues disk remediation with cleanup when the last analysis recommends cleanup candidates", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("давай продолжай", [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      {
        role: "assistant",
        content: [
          "Read-only анализ файловой системы выполнен.",
          "ROOT_FREE_GB=8",
          "CLEANUP_RECLAIM_ESTIMATE_GB=4",
          "DISK_REMEDIATION_STATUS=CLEANUP_CANDIDATES"
        ].join("\n")
      }
    ]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("disk_cleanup_execute");
    expect(String(intent?.input.command)).toContain("journalctl --vacuum-time=7d");
    expect(String(intent?.input.command)).toContain("apt-get clean");
    expect(String(intent?.input.command)).toContain("find /tmp /var/tmp");
  });

  it("keeps blocked disk remediation follow-ups in explanation mode", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      {
        role: "assistant",
        content: [
          "Read-only анализ файловой системы выполнен.",
          "ROOT_FREE_GB=4",
          "ROOT_VG_FREE_GB=0",
          "CLEANUP_RECLAIM_ESTIMATE_GB=0",
          "DISK_REMEDIATION_STATUS=BLOCK"
        ].join("\n")
      }
    ]);
    expect(intent?.tool).toBe("shell");
    expect(intent?.action).toBe("run");
    expect(String(intent?.input.command)).toContain("Disk remediation analysis is blocked");
  });

  it("does not answer Docker version from memory; it initiates a remote read-only check", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("Посмотри какой версии установлен докер на сервере test@100.75.157.31");
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "test@100.75.157.31", command: "docker --version" }
    });
  });

  it("strips sentence punctuation from explicit ssh targets", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("Посмотри какой версии докер на сервере ssh test@100.75.157.31.");
    expect(intent?.input.host).toBe("test@100.75.157.31");
  });

  it("distinguishes Docker Engine plugins from Docker Compose plugin", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const history = [{ role: "user", content: "сервер ssh test@100.75.157.31" }];
    const engine = core.detectToolIntent("а плагины установлены для докера?", history);
    expect(engine).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { command: "docker plugin ls" }
    });
    const compose = core.detectToolIntent("плагин для docker compose", history);
    expect(compose?.tool).toBe("ssh");
    expect(compose?.action).toBe("run_remote_command");
    expect(String(compose?.input.command)).toContain("docker compose version");
    expect(String(compose?.input.command)).toContain("docker-compose version");
    expect(String(compose?.input.command)).not.toContain("docker plugin ls");
  });

  it("checks GitLab presence with docker ps -a and cautious secondary checks", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("проверь развернут ли гитлаб на сервере?", [{ role: "user", content: "ssh test@100.75.157.31" }]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(String(intent?.input.command)).toContain("docker ps -a");
    expect(String(intent?.input.command)).toContain("gitlab-(ce|ee)");
  });

  it("starts GitLab deploy requests with read-only preflight when readiness is not established", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("подними гитлаб в докере", [{ role: "user", content: "сервер ssh test@100.75.157.31" }]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(String(intent?.input.command)).toContain("docker --version");
    expect(String(intent?.input.command)).toContain("docker compose version");
    expect(String(intent?.input.command)).toContain("docker ps -a");
    expect(String(intent?.input.command)).not.toContain("docker compose up -d");
    expect(intent?.input.summaryKind).toBe("gitlab_preflight");
  });

  it("adds the contextual SSH user to the docker group instead of retrying GitLab deploy", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const history = [
      { role: "user", content: "сервер ssh test@100.79.174.87" },
      {
        role: "assistant",
        content: [
          "Ошибка Docker socket.",
          "Чтобы исправить это, нужно добавить пользователя `test` в группу `docker`.",
          "Команда: ssh -o BatchMode=yes -o ConnectTimeout=10 'test@100.79.174.87' 'sudo usermod -aG docker test'"
        ].join("\n")
      }
    ];
    const intent = core.detectToolIntent("пароль есть, теперь попробуй", history);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.79.174.87");
    expect(intent?.input.summaryKind).toBe("docker_group_membership");
    expect(String(intent?.input.command)).toContain("sudo usermod -aG docker");
    expect(String(intent?.input.command)).toContain("target_user='test'");
    expect(String(intent?.input.command)).not.toContain("gitlab/gitlab-ce");
  });

  it("recognizes an explicit docker user/group request on the remembered server", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("создай докер юзера", [{ role: "user", content: "ssh test@100.79.174.87" }]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.79.174.87");
    expect(intent?.input.summaryKind).toBe("docker_group_membership");
    expect(String(intent?.input.command)).toContain("sudo groupadd -f docker");
    expect(String(intent?.input.command)).toContain("sudo usermod -aG docker");
  });

  it("uses a single saved project target automatically for gitlab verify requests", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const projectProfile = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "gitlab",
      stack: "gitlab",
      workspace_path: "/srv/gitlab",
      deployment_profile: {
        targets: [{ environment: "prod", host: "100.75.157.31", installDir: "/srv/gitlab", url: "http://localhost:8080" }]
      },
      metadata: {}
    };
    const resolved = core.resolveProjectTarget("проверь текущее состояние деплоя", projectProfile);
    const intent = core.detectToolIntent("проверь текущее состояние деплоя", [], projectProfile, resolved.target);
    expect(resolved.selectionRequired).toBe(false);
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.31", summaryKind: "gitlab_verify" }
    });
    expect(String(intent?.input.command)).toContain("/srv/gitlab");
  });

  it("asks for environment selection when a project has multiple deployment targets", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const projectProfile = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "gitlab",
      stack: "gitlab",
      workspace_path: "/srv/gitlab",
      deployment_profile: {
        targets: [
          { environment: "prod", host: "100.75.157.31", installDir: "/srv/gitlab" },
          { environment: "staging", host: "100.75.157.32", installDir: "/srv/gitlab-staging" }
        ]
      },
      metadata: {}
    };
    const resolved = core.resolveProjectTarget("проверь текущее состояние деплоя", projectProfile);
    expect(resolved.selectionRequired).toBe(true);
    expect(resolved.options).toHaveLength(2);
  });

  it("reuses the active session target when a project has multiple deployment targets", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const projectProfile = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "gitlab",
      stack: "gitlab",
      workspace_path: "/srv/gitlab",
      deployment_profile: {
        targets: [
          { environment: "prod", host: "100.75.157.31", installDir: "/srv/gitlab" },
          { environment: "staging", host: "100.75.157.32", installDir: "/srv/gitlab-staging" }
        ]
      },
      metadata: {}
    };
    const resolved = core.resolveProjectTarget("проверь текущее состояние деплоя", projectProfile, {
      active_target_environment: "staging",
      active_target_host: "100.75.157.32",
      active_target_path: "/srv/gitlab-staging"
    });
    const intent = core.detectToolIntent("проверь текущее состояние деплоя", [], projectProfile, resolved.target);
    expect(resolved.selectionRequired).toBe(false);
    expect(resolved.target).toMatchObject({
      environment: "staging",
      host: "100.75.157.32",
      installDir: "/srv/gitlab-staging"
    });
    expect(intent).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.32", summaryKind: "gitlab_verify" }
    });
    expect(String(intent?.input.command)).toContain("/srv/gitlab-staging");
  });

  it("lets an explicit environment override the previously active session target", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const projectProfile = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "gitlab",
      stack: "gitlab",
      workspace_path: "/srv/gitlab",
      deployment_profile: {
        targets: [
          { environment: "prod", host: "100.75.157.31", installDir: "/srv/gitlab" },
          { environment: "staging", host: "100.75.157.32", installDir: "/srv/gitlab-staging" }
        ]
      },
      metadata: {}
    };
    const resolved = core.resolveProjectTarget("используй prod и проверь текущее состояние деплоя", projectProfile, {
      active_target_environment: "staging",
      active_target_host: "100.75.157.32",
      active_target_path: "/srv/gitlab-staging"
    });
    expect(resolved.selectionRequired).toBe(false);
    expect(resolved.target).toMatchObject({
      environment: "prod",
      host: "100.75.157.31",
      installDir: "/srv/gitlab"
    });
  });

  it("routes project-scoped GitLab playbooks to deterministic read-only SSH workflows", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const projectProfile = {
      id: "11111111-1111-1111-1111-111111111111",
      name: "gitlab",
      stack: "gitlab",
      workspace_path: "/srv/gitlab",
      deployment_profile: {
        targets: [{ environment: "prod", host: "100.75.157.31", installDir: "/srv/gitlab" }]
      },
      metadata: {}
    };
    const resolved = core.resolveProjectTarget("сделай preflight перед deploy", projectProfile);
    const preflight = core.detectToolIntent("сделай gitlab preflight перед deploy", [], projectProfile, resolved.target);
    const deployPlan = core.detectToolIntent("подготовь план деплоя", [], projectProfile, resolved.target);
    const rollbackPlan = core.detectToolIntent("подготовь rollback plan без изменений", [], projectProfile, resolved.target);
    const postDeployAudit = core.detectToolIntent("сделай post-deploy audit", [], projectProfile, resolved.target);

    expect(preflight).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.31", summaryKind: "gitlab_preflight" }
    });
    expect(String(preflight?.input.command)).toContain("GITLAB_PREFLIGHT_STATUS");

    expect(deployPlan).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.31", summaryKind: "gitlab_deploy_plan" }
    });
    expect(String(deployPlan?.input.command)).toContain("GITLAB_DEPLOY_PLAN_READY=YES");

    expect(rollbackPlan).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.31", summaryKind: "gitlab_rollback_plan" }
    });
    expect(String(rollbackPlan?.input.command)).toContain("GITLAB_ROLLBACK_PLAN_READY=YES");

    expect(postDeployAudit).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.31", summaryKind: "gitlab_post_deploy_audit" }
    });
    expect(String(postDeployAudit?.input.command)).toContain("GITLAB_POST_DEPLOY_AUDIT_READY=YES");
  });

  it("routes project-scoped Docker app playbooks to deterministic read-only SSH workflows", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const projectProfile = {
      id: "22222222-2222-2222-2222-222222222222",
      name: "myapp",
      stack: "docker",
      repo_url: "https://github.com/example/myapp.git",
      workspace_path: "/srv/myapp",
      deployment_profile: {
        targets: [{ environment: "staging", host: "100.75.157.32", installDir: "/srv/myapp", url: "http://localhost:3000/health" }]
      },
      metadata: {}
    };
    const resolved = core.resolveProjectTarget("сделай preflight перед deploy", projectProfile);
    const preflight = core.detectToolIntent("сделай preflight перед deploy", [], projectProfile, resolved.target);
    const deployPlan = core.detectToolIntent("подготовь план деплоя", [], projectProfile, resolved.target);
    const rollbackPlan = core.detectToolIntent("подготовь rollback plan без изменений", [], projectProfile, resolved.target);
    const postDeployAudit = core.detectToolIntent("сделай post-deploy audit", [], projectProfile, resolved.target);

    expect(preflight).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.32", summaryKind: "docker_app_preflight" }
    });
    expect(String(preflight?.input.command)).toContain("DOCKER_APP_PREFLIGHT_STATUS");

    expect(deployPlan).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.32", summaryKind: "docker_app_deploy_plan" }
    });
    expect(String(deployPlan?.input.command)).toContain("DOCKER_APP_DEPLOY_PLAN_READY=YES");

    expect(rollbackPlan).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.32", summaryKind: "docker_app_rollback_plan" }
    });
    expect(String(rollbackPlan?.input.command)).toContain("DOCKER_APP_ROLLBACK_PLAN_READY=YES");

    expect(postDeployAudit).toMatchObject({
      tool: "ssh",
      action: "run_remote_command",
      input: { host: "100.75.157.32", summaryKind: "docker_app_post_deploy_audit" }
    });
    expect(String(postDeployAudit?.input.command)).toContain("DOCKER_APP_POST_DEPLOY_AUDIT_READY=YES");
  });

  it("does not deploy GitLab after a blocked preflight unless the operator explicitly overrides the risk", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const history = [
      { role: "user", content: "сервер ssh test@100.75.157.31" },
      {
        role: "assistant",
        content: "Read-only preflight перед деплоем GitLab выполнен.\nGITLAB_PREFLIGHT_STATUS=BLOCK\nGITLAB_DISK_AVAILABLE_GB=5"
      }
    ];
    const intent = core.detectToolIntent("установи GitLab CE в /srv/gitlab", history);
    expect(intent?.input.summaryKind).toBe("gitlab_preflight");
    expect(String(intent?.input.command)).not.toContain("gitlab/gitlab-ce:");
  });

  it("keeps short GitLab follow-ups in explanation mode after blocked preflight context", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const history = [
      { role: "user", content: "сервер ssh test@100.75.157.31" },
      {
        role: "assistant",
        content: "Read-only preflight перед деплоем GitLab выполнен.\nGITLAB_PREFLIGHT_STATUS=BLOCK\nGITLAB_DISK_AVAILABLE_GB=16"
      }
    ];
    const intent = core.detectToolIntent("приступай к следующему шагу", history);
    expect(intent?.tool).toBe("shell");
    expect(intent?.action).toBe("run");
    expect(String(intent?.input.command)).toContain("GitLab preflight currently blocks deployment");
    expect(String(intent?.input.command)).toContain("explicit override");
    expect(String(intent?.input.command)).not.toContain("gitlab/gitlab-ce:");
  });

  it("creates a read-only GitLab verify command with health and HTTP readiness checks", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("проверь результат установки GitLab на сервере ssh test@100.75.157.31");
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("gitlab_verify");
    expect(String(intent?.input.command)).toContain("docker_or_sudo inspect");
    expect(String(intent?.input.command)).toContain("docker_or_sudo logs");
    expect(String(intent?.input.command)).toContain("GITLAB_HTTP_READY");
    expect(String(intent?.input.command)).not.toContain("docker compose up -d");
  });

  it("routes GitLab deletion on a server to remote SSH destructive command, not local filesystem delete", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("удали на сервере ssh test@100.75.157.31 гитлаб и директорию /srv/gitlab");
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.host).toBe("test@100.75.157.31");
    expect(intent?.input.summaryKind).toBe("gitlab_removal");
    expect(String(intent?.input.command)).toContain("docker_or_sudo compose -f");
    expect(String(intent?.input.command)).toContain("docker_or_sudo");
    expect(String(intent?.input.command)).not.toContain("sudo docker ps");
    expect(String(intent?.input.command)).toContain("sudo rm -rf");
    expect(String(intent?.input.command)).toContain("/srv/gitlab");
  });

  it("routes Jenkins installation through deterministic preflight and deploy follow-up", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const preflight = core.detectToolIntent("установи Jenkins на сервере ssh test@100.79.174.87", []);
    expect(preflight?.tool).toBe("ssh");
    expect(preflight?.input.summaryKind).toBe("jenkins_preflight");
    expect(String(preflight?.input.command)).toContain("JENKINS_PREFLIGHT_STATUS");
    expect(String(preflight?.input.command)).not.toContain("jenkins/jenkins");

    const deploy = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "установи Jenkins на сервере ssh test@100.79.174.87" },
      { role: "assistant", content: "Read-only preflight перед деплоем Jenkins выполнен.\nJENKINS_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(deploy?.tool).toBe("ssh");
    expect(deploy?.input.summaryKind).toBe("jenkins_deploy");
    expect(String(deploy?.input.command)).toContain("jenkins/jenkins:lts-jdk17");
    expect(String(deploy?.input.command)).toContain("JENKINS_HTTP_READY");
    expect(String(deploy?.input.command)).toContain("docker_or_sudo compose -f");
  });

  it("keeps explicit Jenkins install directories with hyphens", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const preflight = core.detectToolIntent("установи Jenkins на сервере ssh test@100.79.174.87 в /srv/jenkins-e2e", []);
    expect(preflight?.input.summaryKind).toBe("jenkins_preflight");
    expect(String(preflight?.input.command)).toContain("/srv/jenkins-e2e");

    const deploy = core.detectToolIntent("приступай к следующему шагу в /srv/jenkins-e2e", [
      { role: "user", content: "установи Jenkins на сервере ssh test@100.79.174.87 в /srv/jenkins-e2e" },
      { role: "assistant", content: "Read-only preflight перед деплоем Jenkins выполнен.\nJENKINS_PREFLIGHT_STATUS=OK" }
    ]);
    expect(deploy?.input.summaryKind).toBe("jenkins_deploy");
    expect(String(deploy?.input.command)).toContain("install_dir='/srv/jenkins-e2e'");
  });

  it("routes Jenkins verify and removal to explicit remote SSH commands", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const verify = core.detectToolIntent("проверь health Jenkins на сервере ssh test@100.79.174.87");
    expect(verify?.input.summaryKind).toBe("jenkins_verify");
    expect(String(verify?.input.command)).toContain("JENKINS_HTTP_READY");
    expect(String(verify?.input.command)).not.toContain("up -d");

    const removal = core.detectToolIntent("удали Jenkins на сервере ssh test@100.79.174.87");
    expect(removal?.input.summaryKind).toBe("jenkins_removal");
    expect(String(removal?.input.command)).toContain("docker_or_sudo compose -f");
    expect(String(removal?.input.command)).toContain("sudo rm -rf");
  });

  it("routes Nexus installation through deterministic preflight and deploy follow-up", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const preflight = core.detectToolIntent("установи Nexus на сервере ssh test@100.79.174.87", []);
    expect(preflight?.tool).toBe("ssh");
    expect(preflight?.input.summaryKind).toBe("nexus_preflight");
    expect(String(preflight?.input.command)).toContain("NEXUS_PREFLIGHT_STATUS");
    expect(String(preflight?.input.command)).not.toContain("sonatype/nexus3:latest");

    const deploy = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "установи Nexus на сервере ssh test@100.79.174.87" },
      { role: "assistant", content: "Read-only preflight перед деплоем Nexus Repository выполнен.\nNEXUS_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(deploy?.tool).toBe("ssh");
    expect(deploy?.input.summaryKind).toBe("nexus_deploy");
    expect(String(deploy?.input.command)).toContain("sonatype/nexus3:latest");
    expect(String(deploy?.input.command)).toContain("NEXUS_HTTP_READY");
    expect(String(deploy?.input.command)).toContain("docker_or_sudo compose -f");
  });

  it("routes Nexus verify and removal to explicit remote SSH commands", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const verify = core.detectToolIntent("проверь health Nexus на сервере ssh test@100.79.174.87");
    expect(verify?.input.summaryKind).toBe("nexus_verify");
    expect(String(verify?.input.command)).toContain("NEXUS_HTTP_READY");
    expect(String(verify?.input.command)).not.toContain("up -d");

    const removal = core.detectToolIntent("удали Nexus на сервере ssh test@100.79.174.87");
    expect(removal?.input.summaryKind).toBe("nexus_removal");
    expect(String(removal?.input.command)).toContain("docker_or_sudo compose -f");
    expect(String(removal?.input.command)).toContain("sudo rm -rf");
  });

  it("keeps explicit Nexus install directories across short follow-ups", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const deploy = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "установи Nexus на сервере ssh test@100.79.174.87 в /srv/nexus-e2e" },
      { role: "assistant", content: "Read-only preflight перед деплоем Nexus Repository выполнен.\nNEXUS_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(deploy?.input.summaryKind).toBe("nexus_deploy");
    expect(String(deploy?.input.command)).toContain("install_dir='/srv/nexus-e2e'");
  });

  it("routes SonarQube installation through deterministic preflight and deploy follow-up", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const preflight = core.detectToolIntent("установи SonarQube на сервере ssh test@100.79.174.87", []);
    expect(preflight?.tool).toBe("ssh");
    expect(preflight?.input.summaryKind).toBe("sonarqube_preflight");
    expect(String(preflight?.input.command)).toContain("SONARQUBE_PREFLIGHT_STATUS");
    expect(String(preflight?.input.command)).toContain("vm.max_map_count");

    const deploy = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "установи SonarQube на сервере ssh test@100.79.174.87" },
      { role: "assistant", content: "Read-only preflight перед деплоем SonarQube выполнен.\nSONARQUBE_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(deploy?.tool).toBe("ssh");
    expect(deploy?.input.summaryKind).toBe("sonarqube_deploy");
    expect(String(deploy?.input.command)).toContain("sonarqube:lts-community");
    expect(String(deploy?.input.command)).toContain("SONARQUBE_HTTP_READY");
    expect(String(deploy?.input.command)).toContain("vm.max_map_count=262144");
  });

  it("routes SonarQube verify and removal to explicit remote SSH commands", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const verify = core.detectToolIntent("проверь health SonarQube на сервере ssh test@100.79.174.87");
    expect(verify?.input.summaryKind).toBe("sonarqube_verify");
    expect(String(verify?.input.command)).toContain("SONARQUBE_HTTP_READY");
    expect(String(verify?.input.command)).toContain("api/system/status");

    const removal = core.detectToolIntent("удали SonarQube на сервере ssh test@100.79.174.87");
    expect(removal?.input.summaryKind).toBe("sonarqube_removal");
    expect(String(removal?.input.command)).toContain("docker_or_sudo compose -f");
    expect(String(removal?.input.command)).toContain("sudo rm -rf");
  });

  it("keeps explicit SonarQube install directories across short follow-ups", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const deploy = core.detectToolIntent("приступай к следующему шагу", [
      { role: "user", content: "установи SonarQube на сервере ssh test@100.79.174.87 в /srv/sonarqube-e2e" },
      { role: "assistant", content: "Read-only preflight перед деплоем SonarQube выполнен.\nSONARQUBE_PREFLIGHT_STATUS=WARN" }
    ]);
    expect(deploy?.input.summaryKind).toBe("sonarqube_deploy");
    expect(String(deploy?.input.command)).toContain("install_dir='/srv/sonarqube-e2e'");
  });

  it("lets the model supervisor correct a bad local deploy intent when server context exists", async () => {
    const reviewed = {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host: "test@100.75.157.31",
        command: "cd /srv/gitlab && docker compose up -d && docker compose ps",
        __approvalPreview: {
          reason: "Remote deploy on the remembered SSH server, not local shell.",
          target: "test@100.75.157.31:/srv/gitlab"
        }
      }
    };
    const core = new AgentCore(fakeLlm(reviewed) as any) as unknown as IntentProbe;
    const intent = await core.resolveToolIntent(
      "запусти docker compose",
      {
        sessionId: "00000000-0000-0000-0000-000000000001",
        userId: "00000000-0000-0000-0000-000000000001"
      },
      {
        session: null,
        commands: [],
        messages: [{ role: "user", content: "сервер ssh test@100.75.157.31" }]
      }
    );
    expect(intent).toMatchObject(reviewed);
  });

  it("rejects unsafe model-reviewed GitLab deploy when deterministic intent selected preflight", async () => {
    const unsafeReviewed = {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host: "test@100.75.157.31",
        command: "cd /srv/gitlab && docker compose up -d",
        __approvalPreview: {
          reason: "Deploy GitLab",
          target: "test@100.75.157.31:/srv/gitlab"
        }
      }
    };
    const core = new AgentCore(fakeLlm(unsafeReviewed) as any) as unknown as IntentProbe;
    const intent = await core.resolveToolIntent(
      "Установи GitLab CE в Docker на сервере ssh test@100.75.157.31. GitLab без лицензии, открывать по localhost, данные хранить на сервере в отдельной директории.",
      {
        sessionId: "00000000-0000-0000-0000-000000000001",
        userId: "00000000-0000-0000-0000-000000000001"
      },
      {
        session: null,
        commands: [],
        messages: []
      }
    );
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("gitlab_preflight");
    expect(String(intent?.input.command)).toContain("docker --version");
    expect(String(intent?.input.command)).not.toContain("docker compose up -d");
  });

  it("keeps deterministic GitLab preflight instead of a model-rewritten create-like command", async () => {
    const reviewed = {
      tool: "ssh",
      action: "run_remote_command",
      input: {
        host: "test@100.75.157.31",
        command: [
          "set -e",
          "docker --version",
          "docker compose version",
          "mkdir -p /srv/gitlab",
          "ls -ld /srv/gitlab"
        ].join("\n"),
        __approvalPreview: {
          reason: "Preflight check for GitLab CE installation on the remote server before deployment. This only inspects environment readiness and creates the target data directory if missing.",
          target: "test@100.75.157.31:/srv/gitlab"
        }
      }
    };
    const core = new AgentCore(fakeLlm(reviewed) as any) as unknown as IntentProbe;
    const intent = await core.resolveToolIntent(
      "Установи GitLab CE на сервер test@100.75.157.31. Используй localhost как URL, данные храни в /srv/gitlab. Сначала действуй безопасно: preflight, потом deploy.",
      {
        sessionId: "00000000-0000-0000-0000-000000000001",
        userId: "00000000-0000-0000-0000-000000000001"
      },
      {
        session: null,
        commands: [],
        messages: []
      }
    );
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("gitlab_preflight");
    expect(String(intent?.input.command)).toContain("GITLAB_PREFLIGHT_STATUS");
    expect(String(intent?.input.command)).not.toContain("mkdir -p /srv/gitlab");
  });

  it("extracts absolute filesystem paths without swallowing the rest of the sentence", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("Создай тестовую папку /tmp/devops-agent-approval-smoke-test, но только после карточки подтверждения.");
    expect(intent).toMatchObject({
      tool: "filesystem",
      action: "create_directory_with_confirmation",
      input: { path: "/tmp/devops-agent-approval-smoke-test" }
    });
  });
});
