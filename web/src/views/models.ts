import { api } from "../api.js";
import { esc, fmtTime, toast } from "../dom.js";
import type { ModelConfig } from "../types.js";

export function models(root: HTMLElement): () => void {
  let configs: ModelConfig[] = [];
  let editing: ModelConfig | null = null;
  let disposed = false;

  root.innerHTML = `
    <div class="page-head">
      <div>
        <div class="eyebrow"><b>03</b><span>MODEL PROVIDERS / 模型接口</span></div>
        <h1>模型 API</h1>
        <p>接入任意兼容 OpenAI Chat Completions 协议的服务，用于生成爬虫脚本。</p>
      </div>
      <button class="btn" id="btn-reload">刷新</button>
    </div>
    <div class="callout" style="margin-top:18px">
      <b>请求格式</b>：<code>POST {API 地址}/chat/completions</code>，使用 Bearer 鉴权。
      API 地址填到 <code>/v1</code> 即可，例如 <code>https://api.openai.com/v1</code>、
      <code>https://api.deepseek.com/v1</code> 或自建网关。
    </div>
    <div id="model-cards"></div>
    <section class="form-card">
      <div class="section-head" style="border-bottom:0;padding-bottom:0">
        <h3 id="form-title">新增模型配置</h3>
        <span class="hint" id="form-mode">NEW PROVIDER</span>
      </div>
      <form id="model-form">
        <div class="form-grid">
          <div class="field">
            <label>配置名称</label>
            <input id="m-name" placeholder="如：DeepSeek 主力" autocomplete="off" required />
          </div>
          <div class="field wide">
            <label>API 地址</label>
            <input id="m-base" placeholder="https://api.deepseek.com/v1" autocomplete="off" required />
          </div>
          <div class="field wide">
            <label>API Key</label>
            <input id="m-key" type="password" placeholder="sk-..." autocomplete="off" />
          </div>
          <div class="field">
            <label>模型名称</label>
            <input id="m-model" placeholder="deepseek-chat" autocomplete="off" required />
          </div>
          <div class="field">
            <label>温度</label>
            <input id="m-temp" type="number" step="0.1" min="0" max="2" value="0.2" />
          </div>
          <div class="field">
            <label>最大输出 tokens</label>
            <input id="m-tokens" type="number" min="512" max="32000" step="256" value="4096" />
          </div>
        </div>
        <label class="checkline">
          <input type="checkbox" id="m-default" /> 设为默认模型
        </label>
        <p class="note">API Key 仅保存在本地 SQLite 数据库，不会上传。编辑时留空表示保持原 Key。</p>
        <div class="form-foot">
          <button class="btn btn-primary" type="submit" id="btn-save">保存配置</button>
          <button class="btn btn-ghost" type="button" id="btn-cancel" style="display:none">取消编辑</button>
        </div>
      </form>
    </section>
  `;

  const cards = root.querySelector<HTMLElement>("#model-cards")!;
  const form = root.querySelector<HTMLFormElement>("#model-form")!;
  const formTitle = root.querySelector<HTMLElement>("#form-title")!;
  const formMode = root.querySelector<HTMLElement>("#form-mode")!;
  const cancelBtn = root.querySelector<HTMLButtonElement>("#btn-cancel")!;
  const field = (id: string) => root.querySelector<HTMLInputElement>(`#${id}`)!;

  function renderCards(): void {
    if (!configs.length) {
      cards.innerHTML = `<div class="empty-box">还没有模型配置。填写下方表单，接入你的第一个大语言模型。</div>`;
      return;
    }
    cards.innerHTML = `<div class="model-grid">${configs
      .map(
        (config) => `
        <article class="model-card${config.is_default ? " is-default" : ""}">
          <div class="model-top">
            <span class="model-name">${esc(config.name)}</span>
            ${config.is_default ? `<span class="badge">默认</span>` : ""}
          </div>
          <dl class="kv">
            <dt>模型</dt><dd title="${esc(config.model)}">${esc(config.model)}</dd>
            <dt>地址</dt><dd title="${esc(config.base_url)}">${esc(config.base_url)}</dd>
            <dt>Key</dt><dd>${config.has_key ? esc(config.api_key_masked) : "未填写"}</dd>
            <dt>温度</dt><dd>${config.temperature}</dd>
            <dt>创建</dt><dd>${fmtTime(config.created_at)}</dd>
          </dl>
          <div class="model-foot">
            <button class="btn btn-sm" data-test="${config.id}">测试连通</button>
            <button class="btn btn-sm" data-edit="${config.id}">编辑</button>
            <button class="btn btn-sm btn-danger" data-delete="${config.id}">删除</button>
          </div>
        </article>`,
      )
      .join("")}</div>`;
  }

  function fillForm(config: ModelConfig | null): void {
    editing = config;
    formTitle.textContent = config ? `编辑「${config.name}」` : "新增模型配置";
    formMode.textContent = config ? "EDIT PROVIDER" : "NEW PROVIDER";
    cancelBtn.style.display = config ? "inline-flex" : "none";
    field("m-name").value = config?.name ?? "";
    field("m-base").value = config?.base_url ?? "";
    field("m-key").value = "";
    field("m-key").placeholder = config?.has_key ? "留空则保持原 Key" : "sk-...";
    field("m-model").value = config?.model ?? "";
    field("m-temp").value = String(config?.temperature ?? 0.2);
    field("m-tokens").value = String(config?.max_tokens ?? 4096);
    field("m-default").checked = Boolean(config?.is_default);
    form.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function load(): Promise<void> {
    try {
      configs = await api.listConfigs();
      if (disposed) return;
      renderCards();
      if (configs.length === 0) {
        fillForm(null);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    }
  }

  cards.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const testId = target.dataset.test;
    const editId = target.dataset.edit;
    const deleteId = target.dataset.delete;
    if (testId) {
      const button = target as HTMLButtonElement;
      button.disabled = true;
      const original = button.textContent;
      button.textContent = "测试中…";
      api
        .testConfig(Number(testId))
        .then((res) => toast(`连接成功：${res.reply || "模型已响应"}`))
        .catch((err) => toast(err instanceof Error ? err.message : String(err), true))
        .finally(() => {
          button.disabled = false;
          button.textContent = original;
        });
    } else if (editId) {
      const config = configs.find((item) => item.id === Number(editId));
      if (config) fillForm(config);
    } else if (deleteId) {
      const config = configs.find((item) => item.id === Number(deleteId));
      if (!config) return;
      if (!window.confirm(`删除模型配置「${config.name}」？`)) return;
      api
        .deleteConfig(config.id)
        .then(async () => {
          toast("配置已删除");
          if (editing?.id === config.id) fillForm(null);
          await load();
        })
        .catch((err) => toast(err instanceof Error ? err.message : String(err), true));
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      name: field("m-name").value.trim(),
      base_url: field("m-base").value.trim(),
      model: field("m-model").value.trim(),
      api_key: field("m-key").value.trim(),
      temperature: Number(field("m-temp").value) || 0.2,
      max_tokens: Number(field("m-tokens").value) || 4096,
      is_default: field("m-default").checked,
    };
    if (!payload.name || !payload.base_url || !payload.model) {
      toast("名称、API 地址、模型名称均为必填", true);
      return;
    }
    const saveBtn = root.querySelector<HTMLButtonElement>("#btn-save")!;
    saveBtn.disabled = true;
    try {
      if (editing) {
        await api.updateConfig(editing.id, payload);
        toast("配置已更新");
      } else {
        await api.createConfig(payload);
        toast("配置已保存");
      }
      fillForm(null);
      form.reset();
      field("m-temp").value = "0.2";
      field("m-tokens").value = "4096";
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener("click", () => {
    fillForm(null);
    form.reset();
  });
  root.querySelector("#btn-reload")?.addEventListener("click", () => void load());

  void load();
  return () => {
    disposed = true;
  };
}
