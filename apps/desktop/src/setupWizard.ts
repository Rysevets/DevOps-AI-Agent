import type { DesktopConfig } from "./configManager.js";
import type { HealthReport } from "./healthcheck.js";
import type { RuntimePaths } from "./runtimePaths.js";

export function setupWizardHtml(report: HealthReport, config: DesktopConfig, paths: RuntimePaths, error?: string) {
  const state = JSON.stringify({ report, config: publicConfig(config), paths, error: error ?? "" }).replace(/</g, "\\u003c");
  return `<!doctype html>
  <html lang="ru">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>DevOps Agent Setup</title>
      <style>
        :root {
          color-scheme: dark;
          --bg:#090b0f; --panel:#11151c; --panel-soft:#151b24; --elevated:#1a222d;
          --border:#26303c; --border-strong:#394656; --text:#d8dee9; --muted:#8b95a5;
          --faint:#697386; --accent:#44c7a1; --warn:#f4b860; --danger:#ff6b6b; --code:#07090d;
        }
        * { box-sizing: border-box; }
        html, body { height:100%; overflow:hidden; }
        body { margin:0; background:var(--bg); color:var(--text); font:13px/1.5 Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
        button, input, select { font:inherit; }
        .shell { height:100vh; display:grid; grid-template-columns:260px minmax(0, 1fr); overflow:hidden; }
        aside { min-height:0; overflow:auto; border-right:1px solid var(--border); background:#0b0e13; padding:18px; }
        main { min-height:0; overflow:auto; padding:22px 28px 28px; }
        h1 { margin:0 0 4px; font-size:18px; }
        h2 { margin:0 0 12px; font-size:16px; }
        h3 { margin:18px 0 8px; font-size:13px; color:var(--muted); text-transform:uppercase; letter-spacing:.04em; }
        p { color:var(--muted); margin:0 0 12px; }
        .brand { margin-bottom:18px; }
        .stepButton { width:100%; display:flex; align-items:center; gap:10px; padding:9px 10px; margin-bottom:6px; color:var(--muted); border:1px solid transparent; border-radius:7px; background:transparent; text-align:left; }
        .stepButton.active { color:var(--text); border-color:var(--border); background:var(--panel-soft); }
        .stepIndex { width:20px; height:20px; display:inline-grid; place-items:center; border:1px solid var(--border); border-radius:50%; font-size:11px; }
        .currentBox { margin-top:18px; padding:12px; border:1px solid var(--border); border-radius:8px; background:var(--panel); }
        .panel { border:1px solid var(--border); background:var(--panel); border-radius:8px; padding:16px; }
        .grid { display:grid; gap:12px; }
        .two { grid-template-columns:repeat(2, minmax(0, 1fr)); }
        label { display:grid; gap:6px; color:var(--muted); }
        input, select { width:100%; min-height:34px; color:var(--text); background:var(--code); border:1px solid var(--border); border-radius:6px; padding:0 10px; }
        input[type="checkbox"] { width:auto; min-height:0; }
        .choice { padding:12px; border:1px solid var(--border); border-radius:8px; background:var(--panel-soft); }
        .choice.disabled { opacity:.55; }
        table { width:100%; border-collapse:collapse; }
        td, th { border-bottom:1px solid var(--border); padding:9px 8px; text-align:left; vertical-align:top; }
        tr:last-child td { border-bottom:0; }
        code, pre { color:#c8d3e0; font-family:ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; white-space:pre-wrap; }
        pre { margin:0; padding:12px; border:1px solid var(--border); border-radius:8px; background:var(--code); max-height:260px; overflow:auto; }
        .dot { display:inline-block; width:8px; height:8px; border-radius:50%; margin-right:8px; background:var(--muted); }
        .dot.ok { background:var(--accent); } .dot.warn { background:var(--warn); } .dot.error { background:var(--danger); }
        .badge { display:inline-flex; align-items:center; min-height:22px; padding:0 8px; border:1px solid var(--border); border-radius:999px; color:var(--muted); font-size:12px; }
        .badge.ok { color:var(--accent); border-color:var(--accent); } .badge.warn { color:var(--warn); border-color:var(--warn); } .badge.error { color:var(--danger); border-color:var(--danger); }
        .actions { display:flex; gap:10px; flex-wrap:wrap; margin-top:16px; }
        button { background:#171d26; color:var(--text); border:1px solid var(--border); border-radius:6px; min-height:34px; padding:0 12px; }
        button.primary { background:rgba(68,199,161,.12); border-color:var(--accent); }
        button.danger { color:var(--danger); border-color:var(--danger); }
        button:disabled { opacity:.5; cursor:not-allowed; }
        button:hover:not(:disabled) { border-color:var(--accent); }
        .errorText { color:var(--danger); }
        .hidden { display:none; }
        .footerNav { position:sticky; bottom:0; display:flex; justify-content:space-between; gap:12px; padding-top:16px; margin-top:18px; background:linear-gradient(transparent, var(--bg) 22%); }
      </style>
    </head>
    <body>
      <div class="shell">
        <aside>
          <div class="brand">
            <h1>DevOps Agent Setup</h1>
            <p>Первичная настройка desktop runtime</p>
          </div>
          <nav id="steps"></nav>
          <div class="currentBox">
            <h3>Текущий runtime</h3>
            <p>Mode: <span id="sideMode"></span></p>
            <p>Provider: <span id="sideProvider"></span></p>
            <p>Model: <span id="sideModel"></span></p>
            <p>Logs: <code id="sideLogs"></code></p>
          </div>
        </aside>
        <main>
          ${error ? `<section class="panel"><span class="badge error">Runtime failed</span><p class="errorText"><code>${escapeHtml(error)}</code></p></section>` : ""}

          <section class="panel step" data-step="0">
            <h2>Step 1: Runtime Check</h2>
            <p>Проверка локального runtime и внешних зависимостей Power Mode.</p>
            <table>
              <thead><tr><th>Компонент</th><th>Статус</th><th>Детали</th></tr></thead>
              <tbody id="healthRows"></tbody>
            </table>
            <div class="actions">
              <button id="retryHealth">Retry</button>
              <button id="openLogs">Open logs</button>
              <button id="copyDiagnostics">Copy diagnostics</button>
            </div>
          </section>

          <section class="panel step hidden" data-step="1">
            <h2>Step 2: Choose Runtime Mode</h2>
            <div class="grid two">
              <label class="choice">
                <span><input type="radio" name="runtimeMode" value="power" /> Power Mode</span>
                <p>Docker + Postgres + Redis. Сейчас это основной production режим.</p>
              </label>
              <label class="choice disabled">
                <span><input type="radio" name="runtimeMode" value="portable" disabled /> Portable Mode</span>
                <p>SQLite/local queue будет добавлен позже. Архитектура уже оставлена открытой.</p>
              </label>
            </div>
            <h3>Database / Queue</h3>
            <div class="grid two">
              <label>Postgres DATABASE_URL<input id="databaseUrl" /></label>
              <label>Redis REDIS_URL<input id="redisUrl" /></label>
            </div>
            <p>В Power Mode приложение управляемо запускает Postgres и Redis через Docker Compose при старте. Docker не устанавливается автоматически: если Docker/Compose недоступны, wizard оставит diagnostics screen.</p>
          </section>

          <section class="panel step hidden" data-step="2">
            <h2>Step 3: Configure Ollama / LLM</h2>
            <div class="grid two">
              <label>Provider
                <select id="provider">
                  <option value="local">local Ollama / OpenAI-compatible</option>
                  <option value="ai_cc">ai_cc</option>
                </select>
              </label>
              <label>Active model<input id="model" /></label>
              <label>Active fallback model<input id="fallbackModel" /></label>
              <label><span><input id="think" type="checkbox" /> Active thinking on</span></label>
            </div>
            <h3>Local Ollama</h3>
            <div class="grid two">
              <label>Ollama URL<input id="ollamaUrl" placeholder="http://127.0.0.1:11434" /></label>
              <label>Ollama model<input id="ollamaModel" placeholder="devops-qwen36" /></label>
              <label>Ollama fallback model<input id="ollamaFallbackModel" placeholder="qwen3-coder:30b-a3b-q4_K_M" /></label>
              <label><span><input id="ollamaThink" type="checkbox" /> Ollama thinking on</span></label>
            </div>
            <h3>ai.cc / OpenAI-compatible</h3>
            <div class="grid two">
              <label>ai.cc Base URL<input id="aiCcBaseUrl" placeholder="https://api.ai.cc/v1" /></label>
              <label>ai.cc Model<input id="aiCcModel" placeholder="gpt-5.4-mini" /></label>
              <label>ai.cc API key<input id="aiCcApiKey" type="password" placeholder="sk-..." /></label>
            </div>
            <div class="actions">
              <button id="testOllama">Test connection</button>
              <span id="ollamaResult" class="badge">not tested</span>
            </div>
          </section>

          <section class="panel step hidden" data-step="3">
            <h2>Step 4: Configure Local Data</h2>
            <div class="grid">
              <label>Data directory<input id="dataDirectory" /></label>
              <label>Logs directory<input id="logsDirectory" /></label>
            </div>
            <div class="actions">
              <button disabled>Reset data placeholder</button>
              <button id="openLogs2">Open logs</button>
            </div>
          </section>

          <section class="panel step hidden" data-step="4">
            <h2>Step 5: First Workspace</h2>
            <p>Эти значения пока сохраняются как desktop defaults и позже могут быть использованы UI для prefill.</p>
            <div class="grid">
              <label>Project name<input id="firstWorkspaceName" placeholder="GitLab Lab" /></label>
              <label>Default server<input id="defaultServerTarget" placeholder="test@100.75.157.31:22" /></label>
              <label>SSH target<input id="defaultSshTarget" placeholder="ssh test@100.75.157.31" /></label>
            </div>
          </section>

          <section class="panel step hidden" data-step="5">
            <h2>Step 6: Run Test</h2>
            <p>Сохраните настройки, перезапустите runtime и проверьте, что API/Web/Worker и зависимости отвечают.</p>
            <div class="actions">
              <button id="saveConfig" class="primary">Save settings</button>
              <button id="restartRuntime" class="primary">Save and restart runtime</button>
              <button id="continueAnyway">Continue anyway if safe</button>
            </div>
            <h3>Diagnostics</h3>
            <pre id="diagnostics"></pre>
          </section>

          <div class="footerNav">
            <button id="prevStep">Back</button>
            <div>
              <button id="saveConfigFooter">Save</button>
              <button id="nextStep" class="primary">Next</button>
            </div>
          </div>
        </main>
      </div>

      <script>
        const initial = ${state};
        const api = window.devopsAgent;
        const steps = [
          "Runtime Check",
          "Runtime Mode",
          "Ollama",
          "Local Data",
          "First Workspace",
          "Run Test"
        ];
        let activeStep = 0;
        let health = initial.report;
        let config = initial.config;
        const $ = (id) => document.getElementById(id);

        function boot() {
          renderSteps();
          fillForm();
          renderHealth();
          renderSide();
          renderStep();
          bind();
          renderDiagnostics();
        }

        function bind() {
          $("prevStep").onclick = () => setStep(Math.max(0, activeStep - 1));
          $("nextStep").onclick = () => setStep(Math.min(steps.length - 1, activeStep + 1));
          $("retryHealth").onclick = refreshHealth;
          $("openLogs").onclick = () => api.openLogs();
          $("openLogs2").onclick = () => api.openLogs();
          $("copyDiagnostics").onclick = () => api.copyDiagnostics();
          $("saveConfig").onclick = saveConfig;
          $("saveConfigFooter").onclick = saveConfig;
          $("restartRuntime").onclick = async () => {
            await saveConfig();
            $("restartRuntime").textContent = "Restarting...";
            const result = await api.restartRuntime();
            if (!result.ok) {
              health = result.health;
              renderHealth();
              renderDiagnostics(result);
              $("restartRuntime").textContent = "Save and restart runtime";
            }
          };
          $("continueAnyway").onclick = async () => {
            await saveConfig({ setupCompleted: true });
            const result = await api.restartRuntime();
            renderDiagnostics(result);
          };
          $("testOllama").onclick = async () => {
            const result = await api.testOllama($("ollamaUrl").value);
            $("ollamaResult").className = "badge " + (result.ok ? "ok" : "error");
            $("ollamaResult").textContent = result.ok ? "reachable" : "failed";
            renderDiagnostics(result);
          };
        }

        function renderSteps() {
          $("steps").innerHTML = steps.map((label, index) => '<button class="stepButton" data-index="' + index + '"><span class="stepIndex">' + (index + 1) + '</span>' + label + '</button>').join("");
          document.querySelectorAll(".stepButton").forEach((button) => {
            button.onclick = () => setStep(Number(button.dataset.index));
          });
        }

        function setStep(index) {
          activeStep = index;
          renderStep();
        }

        function renderStep() {
          document.querySelectorAll(".step").forEach((node) => node.classList.toggle("hidden", Number(node.dataset.step) !== activeStep));
          document.querySelectorAll(".stepButton").forEach((button) => button.classList.toggle("active", Number(button.dataset.index) === activeStep));
          $("prevStep").disabled = activeStep === 0;
          $("nextStep").textContent = activeStep === steps.length - 1 ? "Finish" : "Next";
        }

        function fillForm() {
          document.querySelector('input[name="runtimeMode"][value="' + (config.runtimeMode || "power") + '"]').checked = true;
          $("databaseUrl").value = config.databaseUrl || "";
          $("redisUrl").value = config.redisUrl || "";
          $("provider").value = config.provider || "local";
          $("ollamaUrl").value = config.ollamaUrl || "";
          $("ollamaModel").value = config.ollamaModel || "devops-qwen36";
          $("ollamaFallbackModel").value = config.ollamaFallbackModel || "qwen3-coder:30b-a3b-q4_K_M";
          $("ollamaThink").checked = Boolean(config.ollamaThink);
          $("aiCcBaseUrl").value = config.aiCcBaseUrl || "https://api.ai.cc/v1";
          $("aiCcApiKey").value = config.aiCcApiKey || "";
          $("aiCcModel").value = config.aiCcModel || "gpt-5.4-mini";
          $("model").value = config.model || "";
          $("fallbackModel").value = config.fallbackModel || "";
          $("think").checked = Boolean(config.think);
          $("dataDirectory").value = config.dataDirectory || "";
          $("logsDirectory").value = config.logsDirectory || "";
          $("firstWorkspaceName").value = config.firstWorkspaceName || "";
          $("defaultServerTarget").value = config.defaultServerTarget || "";
          $("defaultSshTarget").value = config.defaultSshTarget || "";
        }

        function readForm(extra = {}) {
          return {
            runtimeMode: document.querySelector('input[name="runtimeMode"]:checked')?.value || "power",
            databaseUrl: $("databaseUrl").value,
            redisUrl: $("redisUrl").value,
            provider: $("provider").value,
            ollamaUrl: $("ollamaUrl").value,
            ollamaModel: $("ollamaModel").value,
            ollamaFallbackModel: $("ollamaFallbackModel").value,
            ollamaThink: $("ollamaThink").checked,
            aiCcBaseUrl: $("aiCcBaseUrl").value,
            aiCcApiKey: $("aiCcApiKey").value,
            aiCcModel: $("aiCcModel").value,
            model: $("model").value,
            fallbackModel: $("fallbackModel").value,
            think: $("think").checked,
            dataDirectory: $("dataDirectory").value,
            logsDirectory: $("logsDirectory").value,
            firstWorkspaceName: $("firstWorkspaceName").value,
            defaultServerTarget: $("defaultServerTarget").value,
            defaultSshTarget: $("defaultSshTarget").value,
            ...extra
          };
        }

        async function saveConfig(extra = {}) {
          const result = await api.saveConfig(readForm(extra));
          if (result.ok) config = result.config;
          renderSide();
          renderDiagnostics(result);
          return result;
        }

        async function refreshHealth() {
          $("retryHealth").textContent = "Checking...";
          health = await api.runHealthcheck();
          $("retryHealth").textContent = "Retry";
          renderHealth();
          renderDiagnostics(health);
        }

        function renderHealth() {
          $("healthRows").innerHTML = (health?.items || []).map((item) => '<tr><td><span class="dot ' + item.status + '"></span>' + escapeHtml(item.name) + '</td><td>' + statusLabel(item.status) + '</td><td><code>' + escapeHtml(item.message) + '</code></td></tr>').join("");
        }

        function renderSide() {
          $("sideMode").textContent = config.runtimeMode || "power";
          $("sideProvider").textContent = config.provider || "local";
          $("sideModel").textContent = config.model || "devops-qwen36";
          $("sideLogs").textContent = config.logsDirectory || initial.paths.logsDir;
        }

        function renderDiagnostics(value = { config, health, paths: initial.paths, error: initial.error }) {
          $("diagnostics").textContent = JSON.stringify(value, null, 2);
        }

        function statusLabel(status) {
          if (status === "ok") return "OK";
          if (status === "warn") return "Warning";
          return "Failed";
        }

        function escapeHtml(value) {
          return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
        }

        boot();
      </script>
    </body>
  </html>`;
}

function publicConfig(config: DesktopConfig) {
  return {
    ...config,
    aiCcApiKey: config.aiCcApiKey ? "configured" : "",
    localAuthToken: config.localAuthToken ? "configured" : ""
  };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return entities[char] ?? char;
  });
}
