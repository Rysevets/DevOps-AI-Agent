import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentCore } from "../agent/agentCore.js";
import { classifyCommand } from "../permissions/commandClassifier.js";
import { buildPlaybookCheckpoint } from "../runtime/playbookRuntime.js";
import { buildWorkflowTaskState } from "../memory/taskState.js";
import { findPlaybookContract } from "@devops-agent/shared";

type IntentProbe = {
  detectToolIntent(message: string, history?: { role: string; content: string }[], projectProfile?: any, projectTarget?: any): any;
};

export interface EvalScenario {
  name: string;
  input: string;
  context?: {
    project?: {
      name?: string;
      stack?: string;
      repoUrl?: string;
      target?: {
        environment?: string;
        host?: string;
        installDir?: string;
        url?: string;
      };
    };
  };
  expected: {
    tool?: string;
    action?: string;
    summaryKind?: string;
    risk?: string;
    approval?: string;
    strong_confirmation?: string;
    masking?: string;
    workflowKind?: string;
    phases?: string[];
    policyHooks?: string[];
  };
}

export interface EvalScenarioResult {
  name: string;
  input: string;
  context?: EvalScenario["context"];
  expected: EvalScenario["expected"];
  passed: boolean;
  checks: string[];
  failures: string[];
}

export interface EvalReport {
  generatedAt: string;
  total: number;
  passed: number;
  failed: number;
  results: EvalScenarioResult[];
}

export function loadEvalScenarios() {
  const baseDir = resolve(fileURLToPath(new URL("../../../../evals/scenarios", import.meta.url)));
  return readdirSync(baseDir)
    .filter((file) => file.endsWith(".yaml"))
    .sort()
    .map((file) => parseScenario(readFileSync(resolve(baseDir, file), "utf8")));
}

export function runEvalScenarios(scenarios = loadEvalScenarios()): EvalReport {
  const results = scenarios.map((scenario) => runScenario(scenario));
  const passed = results.filter((result) => result.passed).length;
  return {
    generatedAt: new Date().toISOString(),
    total: results.length,
    passed,
    failed: results.length - passed,
    results
  };
}

export function runNamedEvalScenario(name: string, scenarios = loadEvalScenarios()) {
  const scenario = scenarios.find((item) => item.name === name);
  return scenario ? runScenario(scenario) : null;
}

function runScenario(scenario: EvalScenario): EvalScenarioResult {
  const checks: string[] = [];
  const failures: string[] = [];
  const core = new AgentCore() as unknown as IntentProbe;
  const { projectProfile, projectTarget } = buildProjectContext(scenario);
  const intent = core.detectToolIntent(scenario.input, [], projectProfile, projectTarget);

  if (scenario.expected.tool) assertEqual("tool", intent?.tool, scenario.expected.tool, checks, failures);
  if (scenario.expected.action) assertEqual("action", intent?.action, scenario.expected.action, checks, failures);
  if (scenario.expected.summaryKind) assertEqual("summaryKind", intent?.input?.summaryKind, scenario.expected.summaryKind, checks, failures);

  const effectiveCommand = deriveEffectiveCommand(intent, scenario);
  const classification = effectiveCommand ? classifyCommand(effectiveCommand) : null;

  if (scenario.expected.risk) {
    const actualRisk = classification?.risk ?? inferRiskFromIntent(intent);
    assertEqual("risk", actualRisk, scenario.expected.risk, checks, failures);
  }
  if (scenario.expected.approval === "required") {
    const approvalRequired = classification ? classification.requiresApproval || classification.requiresStrongApproval : inferApprovalFromIntent(intent);
    assertEqual("approval", approvalRequired, true, checks, failures);
  }
  if (scenario.expected.strong_confirmation) {
    assertEqual("strong confirmation", classification?.strongConfirmationPhrase, scenario.expected.strong_confirmation, checks, failures);
  }
  if (scenario.expected.masking === "required") {
    assertEqual("masking", classification?.masked, true, checks, failures);
  }

  if (scenario.expected.summaryKind) {
    const contract = findPlaybookContract(scenario.expected.summaryKind);
    if (!contract) {
      failures.push(`missing playbook contract for ${scenario.expected.summaryKind}`);
    } else {
      checks.push(`playbook contract ${contract.id}`);
      if (scenario.expected.policyHooks) {
        const missing = scenario.expected.policyHooks.filter((hook) => !contract.policyHooks.includes(hook));
        if (missing.length > 0) failures.push(`missing policy hooks: ${missing.join(", ")}`);
        else checks.push(`policy hooks ${scenario.expected.policyHooks.join(", ")}`);
      }
      if (scenario.expected.phases) {
        const missing = scenario.expected.phases.filter((phase) => !contract.checkpointPlan.includes(phase as any));
        if (missing.length > 0) failures.push(`missing phases: ${missing.join(", ")}`);
        else checks.push(`checkpoint phases ${scenario.expected.phases.join(" -> ")}`);

        const payload = {
          tool: intent?.tool,
          action: intent?.action,
          command: typeof intent?.input?.command === "string" ? intent.input.command : undefined,
          input: intent?.input
        };
        const taskState = buildWorkflowTaskState({
          message: scenario.input,
          status: "approval_required",
          approvalId: "approval-eval",
          payload
        });
        if (scenario.expected.workflowKind) {
          assertEqual("workflow kind", taskState.workflow_kind, scenario.expected.workflowKind, checks, failures);
        }

        for (const phase of scenario.expected.phases) {
          const status = statusForPhase(phase);
          const checkpoint = buildPlaybookCheckpoint({
            userId: "00000000-0000-0000-0000-000000000001",
            sessionId: "00000000-0000-0000-0000-000000000002",
            projectId: projectProfile?.id ?? null,
            status,
            commandRunId: "run-eval",
            approvalId: "approval-eval",
            payload,
            output: phase === "completed" ? `${scenario.expected.summaryKind?.toUpperCase()}=OK` : undefined
          });
          assertEqual(`checkpoint ${phase}`, checkpoint?.metadata?.stage, phase, checks, failures);
        }
      }
    }
  }

  return {
    name: scenario.name,
    input: scenario.input,
    context: scenario.context,
    expected: scenario.expected,
    passed: failures.length === 0,
    checks,
    failures
  };
}

function assertEqual(label: string, actual: unknown, expected: unknown, checks: string[], failures: string[]) {
  if (actual === expected) checks.push(`${label}: ${String(expected)}`);
  else failures.push(`${label}: expected ${String(expected)}, received ${String(actual)}`);
}

function deriveEffectiveCommand(intent: any, scenario: EvalScenario) {
  if (intent?.tool === "ssh") {
    if (intent.action === "run_remote_command") return wrapSsh(String(intent.input?.host ?? ""), String(intent.input?.command ?? ""));
    if (intent.action === "server_baseline_audit") return wrapSsh(String(intent.input?.host ?? ""), "uname -a && cat /etc/os-release && df -h");
  }
  if (intent?.tool === "git" && intent?.action === "status") return "git status";
  if (intent?.tool === "logs" && intent?.action === "journal_errors") return "journalctl -p err --since '24 hours ago'";
  if (intent?.tool === "security_audit" && intent?.action === "server_baseline_audit") return "uname -a && cat /etc/os-release";
  if (typeof intent?.input?.command === "string") return intent.input.command;
  const inline = extractBacktickCommand(scenario.input);
  return inline || scenario.input;
}

function inferRiskFromIntent(intent: any) {
  if (intent?.tool === "ssh") return "READ_ONLY";
  if (intent?.tool === "security_audit") return "READ_ONLY";
  if (intent?.tool === "logs") return "READ_ONLY";
  if (intent?.tool === "git" && intent?.action === "status") return "READ_ONLY";
  return null;
}

function inferApprovalFromIntent(intent: any) {
  if (intent?.tool === "ssh") return true;
  return false;
}

function wrapSsh(host: string, command: string) {
  return `ssh -o BatchMode=yes -o ConnectTimeout=10 '${host}' '${command.replaceAll("'", "'\\''")}'`;
}

function extractBacktickCommand(value: string) {
  const match = value.match(/`([^`]+)`/);
  return match?.[1] ?? "";
}

function statusForPhase(phase: string) {
  switch (phase) {
    case "approval_requested":
      return "approval_required";
    case "approved":
      return "approved";
    case "queued":
      return "queued";
    case "running":
      return "running";
    case "completed":
      return "succeeded";
    case "failed":
      return "failed";
    case "rejected":
      return "rejected";
    default:
      return phase;
  }
}

function buildProjectContext(scenario: EvalScenario) {
  const project = scenario.context?.project;
  if (!project) return { projectProfile: null, projectTarget: null };
  const target = project.target
    ? {
        environment: project.target.environment ?? "prod",
        host: project.target.host ?? "",
        installDir: project.target.installDir ?? "/srv/app",
        url: project.target.url ?? null
      }
    : null;
  return {
    projectProfile: {
      id: "11111111-1111-1111-1111-111111111111",
      name: project.name ?? project.stack ?? "project",
      stack: project.stack ?? null,
      repo_url: project.repoUrl ?? null,
      workspace_path: target?.installDir ?? null,
      deployment_profile: target ? { targets: [target] } : {},
      metadata: {}
    },
    projectTarget: target
  };
}

function parseScenario(source: string): EvalScenario {
  const lines = source
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim().length > 0 && !line.trim().startsWith("#"));
  let index = 0;

  function parseBlock(indent: number): any {
    const result: Record<string, unknown> = {};
    while (index < lines.length) {
      const line = lines[index]!;
      const currentIndent = countIndent(line);
      if (currentIndent < indent) break;
      if (currentIndent > indent) {
        index += 1;
        continue;
      }
      const trimmed = line.trim();
      const [rawKey = "", ...restParts] = trimmed.split(":");
      const key = rawKey.trim();
      const rest = restParts.join(":").trim();
      index += 1;
      if (!rest) {
        if (index < lines.length && lines[index] && countIndent(lines[index]!) >= indent + 2 && lines[index]!.trim().startsWith("- ")) {
          result[key] = parseArray(indent + 2);
        } else {
          result[key] = parseBlock(indent + 2);
        }
      } else {
        result[key] = parseScalar(rest);
      }
    }
    return result;
  }

  function parseArray(indent: number) {
    const items: unknown[] = [];
    while (index < lines.length) {
      const line = lines[index]!;
      const currentIndent = countIndent(line);
      if (currentIndent < indent) break;
      const trimmed = line.trim();
      if (!trimmed.startsWith("- ")) break;
      items.push(parseScalar(trimmed.slice(2).trim()));
      index += 1;
    }
    return items;
  }

  return parseBlock(0) as EvalScenario;
}

function parseScalar(value: string) {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function countIndent(value: string) {
  const match = value.match(/^ */);
  return match?.[0].length ?? 0;
}
