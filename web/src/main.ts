import { api } from "./api.js";
import { models } from "./views/models.js";
import { runsView } from "./views/runs.js";
import { workbench } from "./views/workbench.js";

type Cleanup = (() => void) | null;

let cleanup: Cleanup = null;
let rendering = false;

function currentRoute(): { view: string; id: number | null } {
  const raw = location.hash.replace(/^#\/?/, "").replace(/\/$/, "");
  const parts = raw.split("/").filter(Boolean);
  if (!parts.length) return { view: "workbench", id: null };
  if (parts[0] === "task") {
    const id = Number(parts[1]);
    return { view: "workbench", id: Number.isFinite(id) ? id : null };
  }
  return { view: parts[0], id: null };
}

function setNav(view: string): void {
  document.querySelectorAll<HTMLAnchorElement>("#nav a").forEach((link) => {
    link.classList.toggle("active", link.dataset.view === view);
  });
}

function render(): void {
  if (rendering) return;
  rendering = true;
  try {
    if (typeof cleanup === "function") cleanup();
    cleanup = null;
    const { view, id } = currentRoute();
    const app = document.getElementById("app");
    if (!app) return;
    app.innerHTML = "";
    if (view === "models") {
      cleanup = models(app);
      setNav("models");
    } else if (view === "runs") {
      cleanup = runsView(app);
      setNav("runs");
    } else {
      cleanup = workbench(app, id);
      setNav("workbench");
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  } finally {
    rendering = false;
  }
}

async function pollHealth(): Promise<void> {
  try {
    const health = await api.health();
    const text = document.getElementById("engine-text");
    const box = document.getElementById("engine-status");
    const version = document.getElementById("version-tag");
    if (text) {
      text.textContent = health.busy
        ? health.queue > 0
          ? `引擎运行中 · 队列 ${health.queue}`
          : "引擎运行中"
        : "引擎空闲";
    }
    if (box) box.classList.toggle("is-busy", health.busy);
    if (version) version.textContent = "v" + health.version;
  } catch {
    const text = document.getElementById("engine-text");
    if (text) text.textContent = "引擎离线";
    const box = document.getElementById("engine-status");
    if (box) box.classList.remove("is-busy");
  }
}

if (!location.hash) {
  history.replaceState(null, "", "#/workbench");
}
window.addEventListener("hashchange", render);
render();
void pollHealth();
window.setInterval(() => void pollHealth(), 5000);
