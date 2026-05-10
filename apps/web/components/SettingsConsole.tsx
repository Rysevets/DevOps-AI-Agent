"use client";

import { useEffect, useMemo, useState } from "react";
import { AppShell } from "./AppShell";
import type { EvalReport, EvalScenarioResult } from "../lib/api";
import { fetchEvalReport, replayEvalScenario } from "../lib/api";

const DEFAULT_USER_ID = "00000000-0000-0000-0000-000000000001";

export function SettingsConsole() {
  const [report, setReport] = useState<EvalReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<EvalScenarioResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [replaying, setReplaying] = useState(false);

  const refreshReport = async (preserveSelectionName?: string | null) => {
    setLoading(true);
    const value = await fetchEvalReport();
    setReport(value);
    setSelected((current) => {
      const name = preserveSelectionName ?? current?.name ?? null;
      return value?.results.find((item) => item.name === name) ?? value?.results[0] ?? null;
    });
    setError(value ? null : "Не удалось загрузить eval report.");
    setLoading(false);
  };

  useEffect(() => {
    refreshReport()
      .catch((reason) => {
        setError(reason instanceof Error ? reason.message : String(reason));
      });
  }, []);

  const replaySelected = async () => {
    if (!selected) return;
    setReplaying(true);
    setStatusMessage(null);
    try {
      const response = await replayEvalScenario({ name: selected.name, userId: DEFAULT_USER_ID });
      setStatusMessage(`Replay завершен: ${response.result.name} -> ${response.result.passed ? "проходит" : "падает"}`);
      await refreshReport(selected.name);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setReplaying(false);
    }
  };

  const failureNames = useMemo(() => report?.results.filter((item) => !item.passed).map((item) => item.name) ?? [], [report]);

  return (
    <AppShell title="Настройки">
      <section className="statsGrid">
        <article className="panel">
          <div className="panelTitle">Eval-сценарии</div>
          <strong>{report?.total ?? 0}</strong>
        </article>
        <article className="panel">
          <div className="panelTitle">Проходит</div>
          <strong>{report?.passed ?? 0}</strong>
        </article>
        <article className="panel">
          <div className="panelTitle">Падает</div>
          <strong>{report?.failed ?? 0}</strong>
        </article>
        <article className="panel">
          <div className="panelTitle">Сгенерировано</div>
          <strong>{report?.generatedAt ? new Date(report.generatedAt).toLocaleString() : "н/д"}</strong>
        </article>
      </section>

      {error ? (
        <section className="panel">
          <div className="panelTitle">Eval-отчет</div>
          <p>{error}</p>
        </section>
      ) : null}

      {failureNames.length > 0 ? (
        <section className="panel">
          <div className="panelTitle">Нужно внимание</div>
          <p>{failureNames.join(", ")}</p>
        </section>
      ) : null}

      {statusMessage ? (
        <section className="panel">
          <div className="panelTitle">Статус replay</div>
          <p>{statusMessage}</p>
        </section>
      ) : null}

      <section className="consoleLayout">
        <article className="panel listPanel">
          <div className="panelTitle">Результаты сценариев</div>
          {loading ? <div className="muted">Загружаю eval-отчет...</div> : null}
          <div className="listStack">
            {(report?.results ?? []).map((result) => (
              <button
                type="button"
                key={result.name}
                className={`listItem ${selected?.name === result.name ? "active" : ""}`}
                onClick={() => setSelected(result)}
              >
                <strong>{result.name}</strong>
                <span className={`sessionBadge ${result.passed ? "ok" : "danger"}`}>{result.passed ? "проходит" : "падает"}</span>
              </button>
            ))}
          </div>
        </article>

        <article className="panel detailPanel">
          <div className="panelTitle row between">
            <span>Детали сценария</span>
            <div className="row">
              <button type="button" onClick={() => refreshReport(selected?.name ?? null)} disabled={loading}>
                Обновить отчет
              </button>
              <button type="button" onClick={replaySelected} disabled={!selected || replaying}>
                {replaying ? "Replay..." : "Replay сценария"}
              </button>
            </div>
          </div>
          {selected ? (
            <>
              <div className="metaGrid">
                <div>
                  <span className="panelTitle">Сценарий</span>
                  <strong>{selected.name}</strong>
                </div>
                <div>
                  <span className="panelTitle">Статус</span>
                  <strong>{selected.passed ? "проходит" : "падает"}</strong>
                </div>
                <div>
                  <span className="panelTitle">Проверки</span>
                  <strong>{selected.checks.length}</strong>
                </div>
                <div>
                  <span className="panelTitle">Ошибки</span>
                  <strong>{selected.failures.length}</strong>
                </div>
              </div>

              <div className="settingsSections">
                <div>
                  <div className="panelTitle">Промпт</div>
                  <pre className="shell">{selected.input}</pre>
                </div>
                <div>
                  <div className="panelTitle">Ожидаемый контракт</div>
                  <pre className="shell">{JSON.stringify(selected.expected, null, 2)}</pre>
                </div>
                {selected.context ? (
                  <div>
                    <div className="panelTitle">Контекст</div>
                    <pre className="shell">{JSON.stringify(selected.context, null, 2)}</pre>
                  </div>
                ) : null}
              </div>

              <div className="settingsSections">
                <div>
                  <div className="panelTitle">Проверки</div>
                  <ul className="settingsList">
                    {selected.checks.map((check) => (
                      <li key={check}>{check}</li>
                    ))}
                  </ul>
                </div>
                <div>
                  <div className="panelTitle">Ошибки</div>
                  {selected.failures.length > 0 ? (
                    <ul className="settingsList">
                      {selected.failures.map((failure) => (
                        <li key={failure}>{failure}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">В этом сценарии ошибок нет.</p>
                  )}
                </div>
              </div>
            </>
          ) : (
            <p className="muted">Выберите сценарий, чтобы посмотреть проверки.</p>
          )}
        </article>
      </section>
    </AppShell>
  );
}
