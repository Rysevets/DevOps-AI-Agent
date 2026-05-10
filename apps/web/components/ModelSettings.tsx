"use client";

import type { ModelProviderInfo } from "../lib/api";

export interface ModelSettingsValue {
  provider: string;
  model: string;
}

export function ModelSettings({
  value,
  providers,
  loading,
  onChange
}: {
  value: ModelSettingsValue;
  providers: ModelProviderInfo[];
  loading?: boolean;
  onChange: (value: ModelSettingsValue) => void;
}) {
  const providerOptions = providers.length > 0 ? providers : fallbackProviders;
  const selectedProvider = providerOptions.find((provider) => provider.name === value.provider) ?? providerOptions[0];
  const modelOptions = selectedProvider?.models ?? [];

  function changeProvider(providerName: string) {
    const provider = providerOptions.find((item) => item.name === providerName);
    onChange({ provider: providerName, model: provider?.models[0]?.id ?? "" });
  }

  return (
    <section className="panel">
      <div className="panelTitle">Настройки модели</div>
      <label>
        Provider
        <select value={value.provider} onChange={(event) => changeProvider(event.target.value)} disabled={loading && providerOptions.length === 0}>
          {providerOptions.map((provider) => (
            <option value={provider.name} key={provider.name}>
              {providerLabel(provider.name)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Модель
        <select value={value.model} onChange={(event) => onChange({ ...value, model: event.target.value })} disabled={modelOptions.length === 0}>
          {modelOptions.length === 0 ? <option value="">Модели недоступны</option> : null}
          {modelOptions.map((model) => (
            <option value={model.id} key={model.id}>
              {model.name || model.id}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}

const fallbackProviders: ModelProviderInfo[] = [
  {
    name: "ai_cc",
    models: [
      { id: "gpt-5.4-mini", name: "gpt-5.4-mini", provider: "ai_cc", supportsStreaming: true, supportsTools: true },
      { id: "gpt-4o-mini", name: "gpt-4o-mini", provider: "ai_cc", supportsStreaming: true, supportsTools: true }
    ]
  },
  {
    name: "local",
    models: [{ id: "devops-qwen36", name: "devops-qwen36", provider: "local", supportsStreaming: true, supportsTools: true }]
  }
];

function providerLabel(provider: string) {
  if (provider === "ai_cc") return "ai.cc";
  if (provider === "local") return "Local/Ollama";
  return provider;
}
