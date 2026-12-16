const defaults = {
  openaiKey: "",
  openaiModel: "gpt-6.2-sol",
  coordinatorProvider: "openai",
  coordinatorMode: "openai",
  localCoordinatorAgent: "Researcher",
  agents: [
    {
      name: "Researcher",
      role: "Find facts, constraints, and supporting evidence",
      endpoint: "http://127.0.0.1:1234/v1",
      model: "Qwen/Qwen2.5-1.5B-Instruct-GGUF",
      temperature: 0.2,
      enabled: true,
    },
    {
      name: "Analyst",
      role: "Compare options, reason carefully, and identify risks",
      endpoint: "http://127.0.0.1:8000/v1",
      model: "bartowski/SmolLM2-1.7B-Instruct-GGUF",
      temperature: 0.3,
      enabled: true,
    },
    {
      name: "Builder",
      role: "Create implementation details, code, and structured deliverables",
      endpoint: "http://127.0.0.1:8080/v1",
      model: "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF",
      temperature: 0.3,
      enabled: true,
    },
    {
      name: "Desktop Vision",
      role: "Understand screenshots, UI state, layouts, and desktop coordination tasks",
      kind: "vision",
      endpoint: "http://127.0.0.1:8090/v1",
      model: "runanywhere/SmolVLM-500M-Instruct-GGUF",
      temperature: 0.2,
      enabled: true,
    },
    {
      name: "Image Studio",
      role: "Generate lightweight 512×512 images from concise art direction",
      kind: "image",
      endpoint: "http://127.0.0.1:7861/v1",
      model: "gpustack/stable-diffusion-v1-5-GGUF",
      temperature: 0,
      enabled: true,
    },
    {
      name: "Quick Worker",
      role: "Handle fast routing, extraction, and short local tasks",
      endpoint: "http://127.0.0.1:8091/v1",
      model: "Qwen/Qwen3-0.6B-GGUF",
      temperature: 0.2,
      enabled: true,
    },
    {
      name: "Semantic Index",
      role: "Create local embeddings for directory search and retrieval",
      kind: "embedding",
      endpoint: "http://127.0.0.1:8092/v1",
      model: "nomic-ai/nomic-embed-text-v1.5-GGUF",
      temperature: 0,
      enabled: true,
    },
  ],
};
let settings = structuredClone(defaults),
  currentRun = null,
  startedAt = null,
  timer = null,
  tasks = new Map(),
  attachedImage = null,
  generatedImages = [];
const $ = (id) => document.getElementById(id);
let lastEditable = null;
document.addEventListener("focusin", (event) => {
  if (event.target.matches?.("textarea, input:not([type='button']):not([type='submit'])")) lastEditable = event.target;
});
const escapeHtml = (text) =>
  String(text || "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  setTimeout(() => $("toast").classList.remove("show"), 2200);
}

function navigate(page) {
  document
    .querySelectorAll(".page,.nav")
    .forEach((e) => e.classList.remove("active"));
  $(`${page}-page`).classList.add("active");
  document.querySelector(`.nav[data-page="${page}"]`)?.classList.add("active");
  $("page-title").textContent = {
    mission: "Mission control",
    agents: "Local agents",
    settings: "Settings",
  }[page];
}
document
  .querySelectorAll(".nav")
  .forEach((button) => (button.onclick = () => navigate(button.dataset.page)));
$("open-settings").onclick = () => navigate("settings");
$("goal").oninput = () =>
  ($("char-count").textContent = `${$("goal").value.length} / 4,000`);

function renderAgents() {
  $("agent-grid").innerHTML = settings.agents
    .map(
      (a, i) =>
        `<article class="panel agent-card" data-index="${i}"><div class="agent-card-head"><div class="agent-avatar">${escapeHtml(a.name.slice(0, 2).toUpperCase())}</div><span class="chip">${escapeHtml(a.kind || "text")}</span><div class="agent-actions"><input class="toggle field" data-key="enabled" type="checkbox" ${a.enabled ? "checked" : ""}> <button class="icon remove-agent" title="Remove">×</button></div></div><label>Name<input class="field" data-key="name" value="${escapeHtml(a.name)}"></label><label>Specialty<input class="field" data-key="role" value="${escapeHtml(a.role)}"></label><label>Local API endpoint<input class="field" data-key="endpoint" value="${escapeHtml(a.endpoint)}"></label><label>Hugging Face model ID<input class="field" data-key="model" value="${escapeHtml(a.model)}"></label></article>`,
    )
    .join("");
  document.querySelectorAll(".agent-card").forEach((card) => {
    card.querySelectorAll(".field").forEach(
      (input) =>
        (input.onchange = () => {
          const value = input.type === "checkbox" ? input.checked : input.value;
          settings.agents[+card.dataset.index][input.dataset.key] = value;
          updateCounts();
        }),
    );
    card.querySelector(".remove-agent").onclick = () => {
      settings.agents.splice(+card.dataset.index, 1);
      renderAgents();
      updateCounts();
    };
  });
}
function updateCounts() {
  const count = settings.agents.filter((a) => a.enabled).length;
  $("worker-count").textContent =
    `${count} local worker${count === 1 ? "" : "s"}`;
  $("total-count").textContent = count;
}
$("add-agent").onclick = () => {
  settings.agents.push({
    name: `Worker ${settings.agents.length + 1}`,
    role: "General-purpose local assistant",
    kind: "text",
    endpoint: "http://127.0.0.1:1234/v1",
    model: "your-hugging-face/model",
    temperature: 0.3,
    enabled: true,
  });
  renderAgents();
  updateCounts();
};
$("image-input").onchange = () => {
  const file = $("image-input").files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    attachedImage = reader.result;
    $("attachment-preview").classList.remove("hidden");
    $("attachment-preview").innerHTML = "";
    const img = document.createElement("img");
    img.src = attachedImage;
    const text = document.createElement("span");
    text.textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB · vision input`;
    $("attachment-preview").append(img, text);
  };
  reader.readAsDataURL(file);
};

function syncForm() {
  $("openai-key").value = settings.openaiKey || "";
  $("openai-model").value = settings.openaiModel || "gpt-6.2-sol";
  $("coordinator-provider").value = settings.coordinatorProvider || "openai";
  $("coordinator-mode").value = settings.coordinatorMode || "openai";
  refreshCoordinatorOptions();
  $("local-coordinator").value = settings.localCoordinatorAgent || "Researcher";
  updateCoordinatorFields();
  renderAgents();
  updateCounts();
}
function refreshCoordinatorOptions() {
  const select = $("local-coordinator");
  const current = settings.localCoordinatorAgent || "Researcher";
  const candidates = settings.agents.filter(a => a.enabled !== false && (!a.kind || a.kind === "text"));
  select.innerHTML = candidates.map(a => `<option value="${escapeHtml(a.name)}">${escapeHtml(a.name)} · ${escapeHtml(a.model)}</option>`).join("");
  if (candidates.some(a => a.name === current)) select.value = current;
  else if (candidates[0]) select.value = candidates[0].name;
  settings.localCoordinatorAgent = select.value;
}
function updateCoordinatorFields() {
  const local = $("coordinator-mode").value === "local";
  $("openai-coordinator-fields").classList.toggle("hidden", local);
  $("local-coordinator-row").classList.toggle("hidden", !local);
  updateCoordinatorProviderFields();
}
function updateCoordinatorProviderFields() {
  const provider = $("coordinator-provider").value;
  const placeholders = {
    openai: { key: "sk-…", model: "gpt-6.2-sol" },
    openrouter: { key: "sk-or-v1-…", model: "qwen/qwen3.8-flash" },
    gemini: { key: "AIza…", model: "gemini-4-hydrogen" },
  };
  $("openai-key").placeholder = placeholders[provider].key;
  $("openai-model").placeholder = placeholders[provider].model;
}
$("coordinator-mode").onchange = updateCoordinatorFields;
$("coordinator-provider").onchange = () => {
  const provider = $("coordinator-provider").value;
  const model = $("openai-model");
  const defaults = {
    openai: "gpt-6.2-sol",
    openrouter: "qwen/qwen3.8-flash",
    gemini: "gemini-4-hydrogen",
  };
  if (Object.values(defaults).includes(model.value)) model.value = defaults[provider];
  updateCoordinatorProviderFields();
};
$("local-coordinator").onchange = () => { settings.localCoordinatorAgent = $("local-coordinator").value; };
function formSettings() {
  settings.openaiKey = $("openai-key").value.trim();
  settings.openaiModel = $("openai-model").value.trim() || "gpt-6.2-sol";
  settings.coordinatorProvider = $("coordinator-provider").value;
  settings.coordinatorMode = $("coordinator-mode").value;
  settings.localCoordinatorAgent = $("local-coordinator").value;
  return settings;
}
$("save-settings").onclick = async () => {
  await window.relay.saveSettings(formSettings());
  $("save-state").textContent = "Saved just now.";
  toast("Configuration saved");
};
$("test-connections").onclick = async () => {
  formSettings();
  $("health-list").textContent = "Testing endpoints…";
  const checks = await window.relay.testConnections(settings);
  $("health-list").innerHTML =
    checks
      .map(
        (c) =>
          `<div class="health-row"><span>${escapeHtml(c.name)}</span><span class="${c.ok ? "ok" : "bad"}">${escapeHtml(c.message)} · ${c.latency}ms</span></div>`,
      )
      .join("") || "No runners configured.";
};

function resetRun() {
  tasks.clear();
  $("timeline").className = "timeline";
  $("timeline").innerHTML = "";
  $("output").textContent = "Waiting for the coordinator and workers…";
  $("output").classList.add("muted");
  $("complete-count").textContent = "0";
  $("task-total").textContent = "Planning tasks…";
  $("run-status").textContent = "Planning";
  $("run-detail").textContent = "Coordinator is decomposing the mission";
  $("cancel-button").classList.remove("hidden");
  $("run-button").disabled = true;
  startedAt = Date.now();
  timer = setInterval(() => {
    const s = Math.floor((Date.now() - startedAt) / 1000);
    $("elapsed").textContent =
      `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 1000);
}
function addEvent(icon, title, meta, text = "") {
  const el = document.createElement("div");
  el.className = "event";
  el.innerHTML = `<div class="event-icon">${icon}</div><div><div class="event-title">${escapeHtml(title)}</div><div class="event-meta">${escapeHtml(meta)}</div>${text ? `<div class="event-text">${escapeHtml(text)}</div>` : ""}</div>`;
  $("timeline").appendChild(el);
  $("timeline").scrollTop = $("timeline").scrollHeight;
  return el;
}
$("run-button").onclick = async () => {
  const goal = $("goal").value.trim();
  if (!goal) return toast("Describe a mission first");
  if ((settings.coordinatorMode || "openai") === "openai" && !settings.openaiKey)
    return (navigate("settings"), toast("Add your cloud coordinator API key"));
  resetRun();
  try {
    const { runId } = await window.relay.start({ goal, image: attachedImage });
    currentRun = runId;
  } catch (e) {
    finish("Failed", e.message);
  }
};
$("cancel-button").onclick = () =>
  currentRun && window.relay.cancel(currentRun);
function finish(status, detail) {
  clearInterval(timer);
  $("run-status").textContent = status;
  $("run-detail").textContent = detail;
  $("active-count").textContent = "0";
  $("cancel-button").classList.add("hidden");
  $("run-button").disabled = false;
  currentRun = null;
}

window.relay.onEvent((event) => {
  if ($("master-control").classList.contains("armed")) {
    const targets = { "run.started": [420, 245], "planner.started": [720, 330], "planner.completed": [860, 430], "task.started": [570, 560], "task.completed": [760, 560], "synthesis.started": [1040, 540], "run.completed": [1110, 620] };
    const target = targets[event.type];
    if (target) window.relay.desktopAction({ type: "move", x: target[0], y: target[1] }).catch(() => {});
  }
  if (currentRun && event.runId !== currentRun) return;
  if (event.type === "run.started") {
    addEvent("◎", "Mission accepted", "Coordinator online", event.goal);
  }
  if (event.type === "planner.started") {
    addEvent("⌘", "Coordinator is planning", event.model);
  }
  if (event.type === "planner.completed") {
    $("run-status").textContent = "Running";
    $("task-total").textContent = `0 of ${event.plan.tasks.length} tasks`;
    $("run-detail").textContent = event.plan.summary;
    event.plan.tasks.forEach((t) =>
      tasks.set(t.id, { ...t, state: "queued", text: "" }),
    );
    addEvent(
      "◇",
      "Plan created",
      `${event.plan.tasks.length} tasks · ${event.plan.summary}`,
    );
  }
  if (event.type === "task.started") {
    const t = tasks.get(event.task.id) || event.task;
    t.state = "running";
    tasks.set(event.task.id, t);
    $("active-count").textContent = [...tasks.values()].filter(
      (x) => x.state === "running",
    ).length;
    addEvent(
      "↗",
      event.task.title,
      `${event.agent.name} · ${event.agent.model}`,
    );
  }
  if (event.type === "task.delta") {
    const t = tasks.get(event.taskId);
    if (t) t.text += event.delta;
  }
  if (event.type === "task.completed") {
    const t = tasks.get(event.taskId);
    if (t) t.state = "done";
    const done = [...tasks.values()].filter((x) => x.state === "done").length;
    $("complete-count").textContent = done;
    $("task-total").textContent = `${done} of ${tasks.size} tasks`;
    $("active-count").textContent = [...tasks.values()].filter(
      (x) => x.state === "running",
    ).length;
    addEvent(
      "✓",
      t?.title || event.taskId,
      "Worker completed",
      event.result.slice(0, 500),
    );
  }
  if (event.type === "task.failed")
    addEvent("!", "Worker failed", event.taskId, event.message);
  if (event.type === "desktop.target") {
    window.relay.desktopAction({ type: "move", x: event.x, y: event.y }).catch((error) => toast(error.message));
    addEvent("⌖", `Desktop target: ${event.label}`, `${Math.round(event.confidence * 100)}% confidence · ${event.x}, ${event.y}`, `${event.reason || "Located by local desktop VLM/OCR."} No click executed.`);
  }
  if (event.type === "desktop.observation") {
    addEvent("◉", event.label, "Local SmolVLM OCR · ungrounded", `${event.detail || "The screen was inspected, but no reliable cursor coordinate was produced."} The run will continue without clicking.`);
  }
  if (event.type === "image.generated") {
    generatedImages.push(event.image);
    const el = addEvent("▧", "Image generated", event.taskId);
    const img = document.createElement("img");
    img.className = "generated-image";
    img.src = event.image;
    el.querySelector("div:last-child").appendChild(img);
  }
  if (event.type === "synthesis.started") {
    $("run-status").textContent = "Synthesizing";
    $("run-detail").textContent = "Coordinator is assembling the final output";
    addEvent("✦", "Synthesizing results", "OpenAI coordinator");
  }
  if (event.type === "run.completed") {
    $("output").textContent = event.result;
    for (const source of generatedImages) {
      const img = document.createElement("img");
      img.className = "generated-image";
      img.src = source;
      $("output").appendChild(img);
    }
    $("output").classList.remove("muted");
    addEvent("✓", "Mission complete", "Final output is ready");
    finish("Complete", "All tasks finished successfully");
  }
  if (event.type === "run.error") {
    addEvent("!", "Run stopped", "Error", event.message);
    finish("Failed", event.message);
    toast(event.message);
  }
});
$("copy-output").onclick = async () => {
  await navigator.clipboard.writeText($("output").textContent);
  toast("Output copied");
};
window.relay.onCursor((point) => {
  $("mission-cursor").textContent = `${point.x}, ${point.y}`;
  $("master-control").classList.toggle("armed", point.armed);
  $("master-control").textContent = point.armed ? "⌖ Agent cursor: ON" : "⌖ Agent cursor: OFF";
});
$("master-control").onclick = async () => {
  const currentlyArmed = $("master-control").classList.contains("armed");
  if (currentlyArmed) {
    await window.relay.desktopArm(false);
    toast("Agent cursor stopped");
    (lastEditable || $("goal")).focus({ preventScroll: true });
    return;
  }
  if (!confirm("Enable the separate RelayDesk agent cursor for this session? It visualizes agent targets without moving your Windows mouse.")) return;
  await window.relay.desktopArm(true);
  toast("Separate agent cursor enabled");
  (lastEditable || $("goal")).focus({ preventScroll: true });
};
document.addEventListener("keydown", async (event) => {
  if (event.key === "Escape" && $("master-control").classList.contains("armed")) {
    await window.relay.desktopArm(false);
    toast("Emergency stop - agent cursor disabled");
  }
});
$("directory-open").onclick = async () => {
  const result = await window.relay.chooseDirectory();
  if (result.canceled) return;
  settings.workspaceDirectory = result.path;
  $("workspace-pill").textContent = result.path.split(/[\\/]/).pop() || result.path;
  $("workspace-pill").title = result.path;
  toast("Workspace directory opened");
};
(async () => {
  const saved = await window.relay.getSettings();
  settings = { ...defaults, ...saved };
  if (settings.workspaceDirectory) {
    $("workspace-pill").textContent = settings.workspaceDirectory.split(/[\\/]/).pop() || settings.workspaceDirectory;
    $("workspace-pill").title = settings.workspaceDirectory;
  }
  const savedAgents = saved.agents || [];
  settings.agents = [
    ...savedAgents,
    ...defaults.agents.filter(
      (candidate) =>
        !savedAgents.some((existing) => existing.name === candidate.name),
    ),
  ];
  refreshCoordinatorOptions();
  syncForm();
})();
