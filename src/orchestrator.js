const { randomUUID } = require('node:crypto');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
function parseDesktopTarget(value) {
  const text = String(value || '').trim();
  const json = text.match(/\{[\s\S]*?\}/);
  if (json) {
    try {
      const parsed = JSON.parse(json[0]);
      if (Number.isFinite(Number(parsed.x)) && Number.isFinite(Number(parsed.y))) return parsed;
    } catch {}
  }
  const labelled = text.match(/x\s*[:=]\s*(\d+(?:\.\d+)?)\D{1,30}y\s*[:=]\s*(\d+(?:\.\d+)?)/i);
  if (labelled) return { target: 'UI target', x: Number(labelled[1]), y: Number(labelled[2]), confidence: 0.45, reason: 'Coordinates recovered from VLM text' };
  const pair = text.match(/(?:^|\s|\()\s*(\d{1,4})\s*[,;]\s*(\d{1,4})\s*(?:$|\s|\))/);
  if (pair) return { target: 'UI target', x: Number(pair[1]), y: Number(pair[2]), confidence: 0.4, reason: 'Coordinates recovered from VLM retry' };
  return null;
}
const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'tasks'], properties: {
    summary: { type: 'string' },
    tasks: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'object', additionalProperties: false,
      required: ['id', 'title', 'instructions', 'agent', 'dependsOn', 'mode', 'tool'], properties: {
        id: { type: 'string' }, title: { type: 'string' }, instructions: { type: 'string' },
        agent: { type: 'string' }, dependsOn: { type: 'array', items: { type: 'string' } },
        mode: { type: 'string', enum: ['text', 'vision', 'image', 'tool'] },
        tool: { type: 'string', enum: ['none', 'calculator', 'current_time', 'runner_health', 'desktop_plan', 'desktop_vlm_ocr', 'official_download', 'directory_list', 'directory_search', 'directory_open', 'file_read', 'open_pdf', 'create_cv_pdf', 'generate_email_draft', 'open_system_settings', 'open_wifi_settings', 'wifi_off', 'hotspot_on'] }
      }
    }}
  }
};
const CV_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['name', 'headline', 'contact', 'summary', 'skills', 'experience', 'projects', 'education', 'certifications', 'languages', 'sampleNote'],
  properties: {
    name: { type: 'string' }, headline: { type: 'string' },
    contact: { type: 'object', additionalProperties: false, required: ['location', 'email', 'phone', 'link'], properties: {
      location: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' }, link: { type: 'string' }
    } },
    summary: { type: 'string' },
    skills: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['category', 'items'], properties: { category: { type: 'string' }, items: { type: 'array', items: { type: 'string' } } } } },
    experience: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['role', 'company', 'location', 'dates', 'bullets'], properties: { role: { type: 'string' }, company: { type: 'string' }, location: { type: 'string' }, dates: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } } } } },
    projects: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'description'], properties: { name: { type: 'string' }, description: { type: 'string' } } } },
    education: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['degree', 'institution', 'dates'], properties: { degree: { type: 'string' }, institution: { type: 'string' }, dates: { type: 'string' } } } },
    certifications: { type: 'array', items: { type: 'string' } }, languages: { type: 'array', items: { type: 'string' } }, sampleNote: { type: 'string' }
  }
};

function coordinatorClientOptions(settings) {
  const options = { apiKey: settings.openaiKey };
  if (settings.coordinatorProvider === 'openrouter') options.baseURL = 'https://openrouter.ai/api/v1';
  if (settings.coordinatorProvider === 'gemini') options.baseURL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
  return options;
}

function createCoordinatorClient(settings) {
  const OpenAI = require('openai');
  return new OpenAI(coordinatorClientOptions(settings));
}

async function requestCoordinator(client, settings, request, signal) {
  if (settings.coordinatorProvider === 'gemini') {
    const messages = [];
    if (request.instructions) messages.push({ role: 'system', content: request.instructions });
    messages.push({ role: 'user', content: request.input });
    const responseFormat = request.schema ? {
      type: 'json_schema',
      json_schema: { ...request.schema, strict: true }
    } : undefined;
    const completion = await client.chat.completions.create({
      model: request.model,
      messages,
      ...(responseFormat ? { response_format: responseFormat } : {})
    }, { signal });
    const outputText = completion.choices?.[0]?.message?.content;
    if (typeof outputText !== 'string') throw new Error('Gemini coordinator returned no text content.');
    return { output_text: outputText, usage: completion.usage };
  }

  const response = await client.responses.create({
    model: request.model,
    ...(request.instructions ? { instructions: request.instructions } : {}),
    input: request.input,
    ...(request.schema ? {
      text: { format: { type: 'json_schema', ...request.schema, strict: true } }
    } : {})
  }, { signal });
  return { output_text: response.output_text, usage: response.usage };
}

class Orchestrator {
  constructor(emit, actions = {}) { this.emit = emit; this.actions = actions; this.controllers = new Map(); }
  event(runId, type, data = {}) { this.emit({ runId, type, at: new Date().toISOString(), ...data }); }
  cancel(runId) { this.controllers.get(runId)?.abort(); return { ok: true }; }

  async start(payload, settings) {
    const runId = randomUUID();
    const controller = new AbortController(); this.controllers.set(runId, controller);
    this.execute(runId, payload, settings, controller.signal).catch(error => {
      this.event(runId, 'run.error', { message: error.message }); this.controllers.delete(runId);
    });
    return { runId };
  }

  async execute(runId, payload, settings, signal) {
    this.event(runId, 'run.started', { goal: payload.goal });
    const agents = (settings.agents || []).filter(a => a.enabled !== false);
    const taskAgents = agents.filter(a => a.kind !== 'embedding');
    if (!taskAgents.length) throw new Error('Enable at least one local worker.');
    const coordinator = resolveCoordinator(settings, agents);
    if (coordinator.mode === 'openai' && !settings.openaiKey) throw new Error('Add a cloud coordinator API key in Settings or switch Coordinator mode to Local model.');
    this.event(runId, 'planner.started', { model: coordinator.label });
    const instructions = coordinatorInstructions(taskAgents);
    let plan;
    if (coordinator.mode === 'openai') {
      const openai = createCoordinatorClient(settings);
      const response = await requestCoordinator(openai, settings, {
        model: settings.openaiModel || 'gpt-6.2-sol',
        instructions,
        input: payload.goal,
        schema: { name: 'execution_plan', schema: PLAN_SCHEMA }
      }, signal);
      plan = JSON.parse(response.output_text);
    } else {
      const planningMessages = [
        { role: 'system', content: `${instructions}\nReturn a JSON object that matches this exact schema: ${JSON.stringify(PLAN_SCHEMA)}` },
        { role: 'user', content: payload.goal }
      ];
      let rawPlan = await localChat(coordinator.agent, planningMessages, signal, true);
      try { plan = parseLocalPlan(rawPlan, taskAgents); }
      catch (firstError) {
        planningMessages.push({ role: 'assistant', content: rawPlan }, { role: 'user', content: `Repair your response. It failed validation: ${firstError.message}. Return only a valid JSON object matching the schema in the system message. Goal: ${payload.goal}` });
        rawPlan = await localChat(coordinator.agent, planningMessages, signal, true);
        plan = parseLocalPlan(rawPlan, taskAgents);
      }
    }
    this.event(runId, 'planner.completed', { plan });

    const results = new Map();
    const pending = [...plan.tasks];
    while (pending.length) {
      if (signal.aborted) throw new Error('Run cancelled');
      const ready = pending.filter(task => task.dependsOn.every(id => results.has(id)));
      if (!ready.length) throw new Error('Plan contains unresolved or circular dependencies.');
      await Promise.all(ready.map(async task => {
        const agent = taskAgents.find(a => a.name === task.agent) || taskAgents[0];
        const context = task.dependsOn.map(id => `Result from ${id}:\n${results.get(id)}`).join('\n\n');
        this.event(runId, 'task.started', { task, agent });
        try {
          let result;
          if (task.mode === 'tool') {
            const includeGoal = (task.tool === 'open_system_settings' && /wi-?fi|wireless|accounts?/i.test(payload.goal))
              || task.tool === 'generate_email_draft' || task.tool === 'create_cv_pdf';
            const toolInput = includeGoal ? `${task.instructions}\nUser request: ${payload.goal}` : task.instructions;
            result = await this.runTool(task.tool, toolInput, agents, settings, runId, context, signal);
          }
          else if (task.mode === 'image') result = await this.runImage(agent, task, settings, signal, runId);
          else result = await this.runLocal(agent, task, context, signal, runId, task.mode === 'vision' ? payload.image : null);
          results.set(task.id, result);
          this.event(runId, 'task.completed', { taskId: task.id, result });
        } catch (error) {
          this.event(runId, 'task.failed', { taskId: task.id, message: error.message }); throw error;
        }
      }));
      ready.forEach(task => pending.splice(pending.indexOf(task), 1));
    }

    if (plan.tasks.some(task => ['wifi_off', 'hotspot_on'].includes(task.tool))) {
      const result = [...results.values()].join('\n\n');
      this.event(runId, 'run.completed', { result });
      this.controllers.delete(runId);
      return;
    }
    this.event(runId, 'synthesis.started');
    const synthesisInput = `Goal: ${payload.goal}\n\nWorker outputs:\n${[...results].map(([id, text]) => `[${id}]\n${text}`).join('\n\n')}`;
    let finalResult, usage;
    if (coordinator.mode === 'openai') {
      const openai = createCoordinatorClient(settings);
      const synthesis = await requestCoordinator(openai, settings, {
        model: settings.openaiModel || 'gpt-6.2-sol',
        instructions: 'Synthesize the worker outputs into one complete, direct answer. Reconcile conflicts and mention important limitations.',
        input: synthesisInput
      }, signal);
      finalResult = synthesis.output_text; usage = synthesis.usage;
    } else {
      finalResult = await localChat(coordinator.agent, [
        { role: 'system', content: 'Synthesize the worker outputs into one complete, direct answer. Reconcile conflicts and mention important limitations.' },
        { role: 'user', content: synthesisInput }
      ], signal);
    }
    this.event(runId, 'run.completed', { result: finalResult, usage });
    this.controllers.delete(runId);
  }

  async runLocal(agent, task, context, signal, runId, image) {
    const url = `${(agent.endpoint || 'http://127.0.0.1:1234/v1').replace(/\/$/, '')}/chat/completions`;
    const response = await fetch(url, { method: 'POST', signal, headers: {
      'Content-Type': 'application/json', ...(agent.apiKey ? { Authorization: `Bearer ${agent.apiKey}` } : {})
    }, body: JSON.stringify({ model: agent.model, stream: true, temperature: agent.temperature ?? 0.3, messages: [
      { role: 'system', content: `You are ${agent.name}, a local specialist. Role: ${agent.role}. Complete only the assigned task.` },
      { role: 'user', content: image ? [{ type: 'text', text: `${task.instructions}${context ? `\n\nDependency context:\n${context}` : ''}` }, { type: 'image_url', image_url: { url: image } }] : `${task.instructions}${context ? `\n\nDependency context:\n${context}` : ''}` }
    ] }) });
    if (!response.ok) throw new Error(`${agent.name} returned HTTP ${response.status}: ${await response.text()}`);
    if (!response.body) return (await response.json()).choices?.[0]?.message?.content || '';
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = ''; let output = '';
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim(); if (data === '[DONE]') continue;
        try { const token = JSON.parse(data).choices?.[0]?.delta?.content || ''; if (token) { output += token; this.event(runId, 'task.delta', { taskId: task.id, delta: token }); } } catch {}
      }
    }
    return output;
  }

  async runImage(agent, task, settings, signal, runId) {
    const endpoint = (agent.endpoint || settings.imageEndpoint || 'http://127.0.0.1:7861/v1').replace(/\/$/, '');
    const response = await fetch(`${endpoint}/images/generations`, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      model: agent.model || 'sd-cpp-local', prompt: `${task.instructions}\n<sd_cpp_extra_args>{"sample_params":{"sample_steps":16,"cfg_scale":7.0,"sample_method":"euler_a"}}</sd_cpp_extra_args>`, n: 1, size: '512x512', output_format: 'png'
    }) });
    if (!response.ok) throw new Error(`Image worker returned HTTP ${response.status}: ${await response.text()}`);
    const body = await response.json();
    const base64 = body.data?.[0]?.b64_json;
    if (!base64) throw new Error('Image worker returned no image data.');
    this.event(runId, 'image.generated', { taskId: task.id, image: `data:image/png;base64,${base64}` });
    return 'Generated one 512×512 image successfully. The image is attached to the run output.';
  }

  async runTool(name, input, agents, settings = {}, runId, context = '', signal = AbortSignal.timeout(120000)) {
    if (name === 'current_time') return `Current local time: ${new Date().toString()}`;
    if (name === 'runner_health') {
      const checks = await Orchestrator.testConnections({ agents: agents.filter(a => a.kind !== 'image') });
      return checks.map(c => `${c.name}: ${c.ok ? 'online' : 'offline'} (${c.latency}ms${c.ok ? '' : `, ${c.message}`})`).join('\n');
    }
    if (name === 'calculator') {
      const expression = (input.match(/[-+*/().\d\s]+/g) || []).sort((a, b) => b.length - a.length)[0]?.trim();
      if (!expression) throw new Error('Calculator found no arithmetic expression.');
      return `${expression} = ${calculate(expression)}`;
    }
    if (name === 'desktop_plan') {
      return `Desktop coordination plan (no actions executed):\n1. Confirm the exact target application and desired outcome.\n2. Inspect the current UI state without changing data.\n3. Propose the smallest reversible action sequence for: ${input}\n4. Request user approval before any external, destructive, security-sensitive, or account action.\n5. Execute one verified step at a time and stop on unexpected UI or permission prompts.`;
    }
    if (name === 'desktop_vlm_ocr') return this.runDesktopVlmOcr(input, agents, runId);
    if (name === 'official_download') return downloadOfficialBambuStudio();
    if (name === 'directory_list') return directoryList(input, settings.workspaceDirectory);
    if (name === 'directory_search') return directorySearch(input, settings.workspaceDirectory);
    if (name === 'directory_open') {
      const target = safeUserPath(input, settings.workspaceDirectory || path.join(os.homedir(), 'Documents'), settings.workspaceDirectory);
      if (!(await fsp.stat(target)).isDirectory()) throw new Error('directory_open requires a folder path.');
      await openWithDefaultApp(this.actions, target);
      return `Opened folder in File Explorer: ${target}`;
    }
    if (name === 'file_read') return fileRead(input, settings.workspaceDirectory);
    if (name === 'open_pdf') {
      const target = safeUserPath(input, undefined, settings.workspaceDirectory);
      if (path.extname(target).toLowerCase() !== '.pdf') throw new Error('open_pdf only opens .pdf files.');
      if (!(await fsp.stat(target)).isFile()) throw new Error('open_pdf requires an existing PDF file.');
      await openWithDefaultApp(this.actions, target);
      return `Opened PDF in the default viewer: ${target}`;
    }
    if (name === 'create_cv_pdf') return createCvPdf(settings, this.actions, input, agents, signal);
    if (name === 'generate_email_draft') return generateEmailDraft(input, agents, settings, this.actions, signal);
    if (name === 'open_system_settings') {
      if (!this.actions.openSystemSettings) throw new Error('System Settings action is unavailable.');
      await this.actions.openSystemSettings(input);
      return 'Executed: opened the operating system Settings app. No settings were changed.';
    }
    if (name === 'open_wifi_settings') {
      if (!this.actions.openSystemSettings) throw new Error('System Settings action is unavailable.');
      await this.actions.openSystemSettings('wifi');
      return 'Executed: opened Windows Settings directly to Network & internet > Wi-Fi. No settings were changed.';
    }
    if (name === 'wifi_off') {
      if (!this.actions.setWifiEnabled) throw new Error('Wi-Fi control is unavailable.');
      const status = await this.actions.setWifiEnabled(false);
      return `Executed: Wi-Fi adapter ${status.adapter} is off. Network access may now be unavailable.`;
    }
    if (name === 'hotspot_on') {
      if (!this.actions.setHotspotEnabled) throw new Error('Mobile hotspot control is unavailable.');
      const status = await this.actions.setHotspotEnabled(true);
      return `Executed: Windows Mobile hotspot is on (${status.state || 'active'}).`;
    }
    throw new Error(`Unsupported tool: ${name}`);
  }

  async runDesktopVlmOcr(input, agents, runId) {
    if (!this.actions.captureDesktop) throw new Error('Desktop capture is unavailable.');
    const agent = agents.find(item => item.kind === 'vision' && item.enabled !== false) || {
      name: 'Desktop Vision', kind: 'vision', endpoint: 'http://127.0.0.1:8090/v1',
      model: 'runanywhere/SmolVLM-500M-Instruct-GGUF', temperature: 0.1, enabled: true
    };
    const capture = await this.actions.captureDesktop(input);
    if (!capture.image) throw new Error('Desktop capture returned no image.');
    const endpoint = `${(agent.endpoint || 'http://127.0.0.1:8090/v1').replace(/\/$/, '')}/chat/completions`;
    const response = await fetch(endpoint, { method: 'POST', headers: {
      'Content-Type': 'application/json', ...(agent.apiKey ? { Authorization: `Bearer ${agent.apiKey}` } : {})
    }, body: JSON.stringify({ model: agent.model, stream: false, temperature: 0.1, messages: [
      { role: 'system', content: 'You are a desktop visual grounding and OCR model. Inspect the screenshot and locate the single best visible UI target for the request. Return JSON only: {"target":"label","x":number,"y":number,"confidence":number,"reason":"short reason"}. x and y are pixel coordinates in the supplied screenshot, with origin at top-left. Never claim a click or setting change.' },
      { role: 'user', content: [{ type: 'text', text: `Request: ${input}\nScreenshot size: ${capture.captureSize.width}x${capture.captureSize.height}. Locate the next relevant visible control.` }, { type: 'image_url', image_url: { url: capture.image } }] }
    ] }) });
    if (!response.ok) throw new Error(`${agent.name} desktop OCR returned HTTP ${response.status}: ${await response.text()}`);
    const body = await response.json();
    let raw = body.choices?.[0]?.message?.content || '';
    if (Array.isArray(raw)) raw = raw.map(part => part.text || part.content || '').join(' ');
    let target = parseDesktopTarget(raw);
    if (!target) {
      const retry = await fetch(endpoint, { method: 'POST', headers: {
        'Content-Type': 'application/json', ...(agent.apiKey ? { Authorization: `Bearer ${agent.apiKey}` } : {})
      }, body: JSON.stringify({ model: agent.model, stream: false, temperature: 0, messages: [
        { role: 'system', content: 'Ground one UI control in a screenshot. Reply with only two integers formatted x,y. No prose.' },
        { role: 'user', content: [{ type: 'text', text: `Find the control requested by: ${input}. Image dimensions are ${capture.captureSize.width} by ${capture.captureSize.height}. Reply x,y only.` }, { type: 'image_url', image_url: { url: capture.image } }] }
      ] }) });
      if (retry.ok) {
        const retryBody = await retry.json();
        let retryRaw = retryBody.choices?.[0]?.message?.content || '';
        if (Array.isArray(retryRaw)) retryRaw = retryRaw.map(part => part.text || part.content || '').join(' ');
        target = parseDesktopTarget(retryRaw);
        raw = `${raw}\n${retryRaw}`.trim();
      }
    }
    if (!target) {
      this.event(runId, 'desktop.observation', { label: 'VLM OCR completed without grounded coordinates', detail: String(raw).slice(0, 500) });
      return `Desktop VLM OCR inspected the live screen but could not reliably ground a cursor coordinate. Observation: ${String(raw).slice(0, 500) || 'no text returned'}. No click was executed; the next deterministic tool may continue.`;
    }
    const sourceX = Number(target.x), sourceY = Number(target.y);
    if (!Number.isFinite(sourceX) || !Number.isFinite(sourceY)) throw new Error(`${agent.name} returned invalid target coordinates.`);
    const x = Math.round(capture.bounds.x + sourceX * capture.size.width / capture.captureSize.width);
    const y = Math.round(capture.bounds.y + sourceY * capture.size.height / capture.captureSize.height);
    this.event(runId, 'desktop.target', { x, y, label: String(target.target || 'UI target'), confidence: Number(target.confidence) || 0, reason: String(target.reason || '') });
    return `Desktop VLM OCR located “${target.target || 'UI target'}” at screen coordinates ${x}, ${y}. RelayDesk moved its separate virtual cursor there; no Windows cursor movement or click was executed.`;
  }

  static async testConnections(settings) {
    const checks = await Promise.all((settings.agents || []).map(async agent => {
      const started = Date.now();
      try { const res = await fetch(`${agent.endpoint.replace(/\/$/, '')}/models`, { headers: agent.apiKey ? { Authorization: `Bearer ${agent.apiKey}` } : {}, signal: AbortSignal.timeout(5000) }); return { name: agent.name, ok: res.ok, latency: Date.now() - started, message: res.ok ? 'Online' : `HTTP ${res.status}` }; }
      catch (error) { return { name: agent.name, ok: false, latency: Date.now() - started, message: error.message }; }
    }));
    return checks;
  }
}

function resolveCoordinator(settings, agents) {
  if ((settings.coordinatorMode || 'openai') === 'local') {
    const agent = agents.find(item => item.name === settings.localCoordinatorAgent && (!item.kind || item.kind === 'text'))
      || agents.find(item => !item.kind || item.kind === 'text');
    if (!agent) throw new Error('Select an enabled local text model in Settings to coordinate missions.');
    return { mode: 'local', agent, label: `${agent.name} · ${agent.model} (local)` };
  }
  const provider = {
    openrouter: 'OpenRouter',
    gemini: 'Gemini',
    openai: 'OpenAI'
  }[settings.coordinatorProvider] || 'OpenAI';
  return { mode: 'openai', label: `${provider} · ${settings.openaiModel || 'gpt-6.2-sol'}` };
}

function coordinatorInstructions(taskAgents) {
  return [
    `You are a coordinator. Break the goal into dependency-linked tasks for these local workers: ${taskAgents.map(a => `${a.name} [${a.kind || 'text'}]: ${a.role}`).join('; ')}. Use only listed agent names. Modes: text for normal workers, vision for screenshot/image understanding, image for image generation, tool for a deterministic utility.`,
    `Available tools: calculator, current_time, runner_health, desktop_plan, desktop_vlm_ocr, official_download, directory_list, directory_search, directory_open, file_read, open_pdf, create_cv_pdf, generate_email_draft, open_system_settings, open_wifi_settings, wifi_off, hotspot_on.`,
    `For desktop requests, use desktop_vlm_ocr after opening the target app/page so the local vision worker reads the live screen and places RelayDesk's separate cursor over the requested target. Use open_system_settings for general operating system Settings; open_wifi_settings for the Wi-Fi page; use wifi_off only when explicitly requested. Use hotspot_on only when explicitly requested. These tools execute actions, so do not replace them with written keyboard instructions.`,
    `Use directory_open when asked to open the selected workspace or a folder in File Explorer. It only opens folders inside Documents, Downloads, or the selected workspace. directory_list and directory_search are read-only; use path="absolute directory" and query="filename text" for directory_search. file_read is limited to text files under the same roots.`,
    `Use open_pdf to open an existing PDF using the default PDF viewer; give path="absolute PDF path". Use create_cv_pdf when asked to make a sample CV PDF; it saves a new file and opens it in the default PDF viewer.`,
    `For email requests, use generate_email_draft. It creates an unsent .eml draft and opens it in the default mail app; never send it. Do not invent a recipient address or personal details; leave the recipient blank unless supplied by the user.`,
    `desktop_plan only proposes a bounded sequence and does not execute actions. desktop_vlm_ocr inspects the primary display and moves the separate virtual cursor; it does not click. official_download may only download the latest official Windows Bambu Studio installer from Bambu Lab's GitHub release and verifies its published SHA-256; it never launches the installer. Set tool to none unless mode is tool. Use image/vision only when the user requests or supplies visual content. Return concise plans with unique task IDs, valid dependencies, and the exact required fields.`
  ].join(' ');
}

async function localChat(agent, messages, signal, json = false) {
  const endpoint = (agent.endpoint || 'http://127.0.0.1:1234/v1').replace(/\/$/, '');
  const response = await fetch(`${endpoint}/chat/completions`, { method: 'POST', signal, headers: {
    'Content-Type': 'application/json', ...(agent.apiKey ? { Authorization: `Bearer ${agent.apiKey}` } : {})
  }, body: JSON.stringify({ model: agent.model, stream: false, temperature: json ? 0.1 : 0.3, ...(json ? { response_format: { type: 'json_object' } } : {}), messages }) });
  if (!response.ok) throw new Error(`${agent.name} coordinator returned HTTP ${response.status}: ${await response.text()}`);
  const body = await response.json();
  return body.choices?.[0]?.message?.content || '';
}

function parseLocalPlan(raw, taskAgents = []) {
  const text = String(raw || '');
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Local coordinator did not return a JSON execution plan. Try another local coordinator model.');
  let plan;
  try { plan = JSON.parse(match[0]); }
  catch { throw new Error('Local coordinator returned invalid JSON. Try another local coordinator model.'); }
  if (!plan || !Array.isArray(plan.tasks) || !plan.tasks.length || plan.tasks.length > 12) throw new Error('Local coordinator plan must contain 1 to 12 tasks.');
  const ids = new Set();
  for (const task of plan.tasks) {
    if (!task || typeof task.id !== 'string' || !task.id || ids.has(task.id)) throw new Error('Local coordinator plan has a missing or duplicate task ID.');
    ids.add(task.id);
    if (typeof task.title !== 'string' || typeof task.instructions !== 'string') throw new Error(`Local coordinator task ${task.id} is missing its title or instructions.`);
    if (typeof task.agent !== 'string' || !taskAgents.some(agent => agent.name === task.agent)) task.agent = taskAgents[0]?.name || '';
    const inferredTool = inferLocalTool(task);
    if (inferredTool !== 'none') {
      task.mode = 'tool';
      task.tool = inferredTool;
    } else if (!['text', 'vision', 'image', 'tool'].includes(task.mode)) {
      task.mode = 'text';
      task.tool = 'none';
    } else if (task.mode !== 'tool') task.tool = 'none';
    else if (!task.tool || task.tool === 'none') task.tool = 'none';
    if (task.mode === 'tool' && !PLAN_SCHEMA.properties.tasks.items.properties.tool.enum.includes(task.tool)) throw new Error(`Local coordinator task ${task.id} selected an unsupported tool.`);
    if (!Array.isArray(task.dependsOn)) task.dependsOn = [];
  }
  for (const task of plan.tasks) for (const dependency of task.dependsOn) if (!ids.has(dependency)) throw new Error(`Local coordinator task ${task.id} depends on unknown task ${dependency}.`);
  return plan;
}

function inferLocalTaskMode(task) {
  const text = `${task.title} ${task.instructions}`.toLowerCase();
  if (/open (windows )?settings|launch settings/.test(text)) return 'tool';
  if (/turn off wi.?fi|disable wi.?fi/.test(text)) return 'tool';
  if (/turn on (the )?(mobile )?hotspot/.test(text)) return 'tool';
  if (/locate|find|identify/.test(text) && /screen|control|toggle|button|setting/.test(text)) return 'tool';
  return 'text';
}

function inferLocalTool(task) {
  const text = `${task.title} ${task.instructions}`.toLowerCase();
  if (/sample|create|generate|make/.test(text) && /cv|résumé|resume/.test(text) && /pdf/.test(text)) return 'create_cv_pdf';
  if (/open/.test(text) && /pdf/.test(text)) return 'open_pdf';
  if (/open|show|browse/.test(text) && /directory|folder|workspace|file explorer/.test(text)) return 'directory_open';
  if (/(generate|write|compose|draft|create).*(email|e-mail|mail)|(email|e-mail|mail).*(draft|message)/.test(text)) return 'generate_email_draft';
  if (/open.*setting/.test(text) && /wi-?fi|wireless|network/.test(text)) return 'open_wifi_settings';
  if (/open (windows )?settings|launch settings/.test(text)) return 'open_system_settings';
  if (/turn off wi.?fi|disable wi.?fi/.test(text)) return 'wifi_off';
  if (/turn on (the )?(mobile )?hotspot/.test(text)) return 'hotspot_on';
  if (/locate|find|identify/.test(text) && /screen|control|toggle|button|setting/.test(text)) return 'desktop_vlm_ocr';
  return 'none';
}

function outputDirectory(settings = {}) {
  const root = settings.workspaceDirectory ? path.resolve(settings.workspaceDirectory) : path.join(os.homedir(), 'Documents');
  return path.join(root, 'RelayDesk Outputs');
}

async function openWithDefaultApp(actions, target) {
  if (!actions.openPath) throw new Error('Opening files and folders is unavailable.');
  const error = await actions.openPath(target);
  if (error) throw new Error(`Could not open ${target}: ${error}`);
}

async function createCvPdf(settings = {}, actions = {}, request = '', agents = [], signal = AbortSignal.timeout(120000)) {
  const cvData = await generateCvData(request, agents, settings, signal);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const output = path.join(outputDirectory(settings), `sample-cv-${stamp}.pdf`);
  await fsp.mkdir(path.dirname(output), { recursive: true });
  const scriptDirectory = __dirname.includes('app.asar') ? __dirname.replace('app.asar', 'app.asar.unpacked') : __dirname;
  await execFileAsync('python', [path.join(scriptDirectory, 'create_cv_pdf.py'), output, JSON.stringify(cvData)], { windowsHide: true, timeout: 30000 });
  const stat = await fsp.stat(output);
  await openWithDefaultApp(actions, output);
  return `Created and opened a sample CV PDF at ${output} (${stat.size} bytes).`;
}

async function generateCvData(request, agents, settings, signal) {
  const instructions = 'Create structured CV content from the user request. Preserve the requested candidate name and roles. Never use a different hard-coded identity. Do not invent factual contact details, dates, employers, qualifications, or achievements. Keep supplied example material but explicitly label unconfirmed sample details in sampleNote. Use bracketed placeholders for missing personal contact fields. Keep sampleNote brief and limited to a reminder to verify example details; never mention tools, files, paths, execution, or system limitations. Keep content concise and suitable for a one- or two-page CV.';
  if ((settings.coordinatorMode || 'openai') === 'openai') {
    if (!settings.openaiKey) throw new Error('Add a cloud coordinator API key or switch to a local coordinator to generate CV content.');
    const openai = createCoordinatorClient(settings);
    const response = await requestCoordinator(openai, settings, {
      model: settings.openaiModel || 'gpt-6.2-sol',
      instructions: `${instructions}\nReturn data matching the required CV schema.`,
      input: request,
      schema: { name: 'cv_content', schema: CV_SCHEMA }
    }, signal);
    return validateCvData(JSON.parse(response.output_text), request);
  }
  const agent = agents.find(item => item.name === settings.localCoordinatorAgent && (!item.kind || item.kind === 'text'))
    || agents.find(item => item.enabled !== false && (!item.kind || item.kind === 'text'));
  if (!agent) throw new Error('Select an enabled local text model to generate CV content.');
  const messages = [
    { role: 'system', content: `${instructions}\nReturn one JSON object matching this schema exactly: ${JSON.stringify(CV_SCHEMA)}` },
    { role: 'user', content: request }
  ];
  let raw = await localChat(agent, messages, signal, true);
  try { return validateCvData(parseJsonObject(raw), request); }
  catch (error) {
    messages.push({ role: 'assistant', content: raw }, { role: 'user', content: `Repair the CV data JSON. Validation error: ${error.message}. Return only the required JSON object.` });
    raw = await localChat(agent, messages, signal, true);
    return validateCvData(parseJsonObject(raw), request);
  }
}

function parseJsonObject(value) {
  const text = String(value || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Coordinator did not return CV JSON.');
  return JSON.parse(match[0]);
}

function validateCvData(data, request = '') {
  if (!data || typeof data.name !== 'string' || !data.name.trim()) throw new Error('CV content is missing the candidate name.');
  for (const field of ['headline', 'summary', 'skills', 'experience', 'projects', 'education', 'certifications', 'languages', 'sampleNote']) {
    if (data[field] === undefined) throw new Error(`CV content is missing ${field}.`);
  }
  const nameHint = request.match(/\bname\s+is\s+([A-Z][\w.'-]*)/i)
    || request.match(/\bname\s*[:=]\s*([A-Z][\w.'-]*)/i)
    || request.match(/^\s*#\s*([A-Z][\w.'-]*)/m)
    || request.match(/\b(?:CV|resume|résumé)\s+(?:for|of)\s+([A-Z][\w.'-]*)/i);
  if (nameHint) data.name = nameHint[1];
  for (const field of ['skills', 'experience', 'projects', 'education', 'certifications', 'languages']) {
    if (!Array.isArray(data[field])) data[field] = [];
  }
  if (/coordinator|pdf tool|not created|saved path|unavailable/i.test(data.sampleNote)) {
    data.sampleNote = /only confirmed personal detail|only name.{0,20}confirmed/i.test(request)
      ? 'Only the name is confirmed. Verify or replace all contact details, employers, education, projects, dates, and achievements before applying.'
      : 'Verify all sample contact details, employers, education, projects, dates, and achievements before applying.';
  }
  data.contact ||= { location: '[City, Country]', email: '[Email]', phone: '[Phone]', link: '[LinkedIn or portfolio]' };
  for (const field of ['location', 'email', 'phone', 'link']) if (typeof data.contact[field] !== 'string') data.contact[field] = `[${field}]`;
  return data;
}

async function generateEmailDraft(input, agents, settings, actions, signal) {
  const localAgent = agents.find(agent => agent.name === settings.localCoordinatorAgent && (!agent.kind || agent.kind === 'text'))
    || agents.find(agent => agent.enabled !== false && (!agent.kind || agent.kind === 'text'));
  const prompt = [
    'Write a polished email draft based only on the user request.',
    'Return plain text in exactly this format: To: <recipient or blank>\nSubject: <short subject>\n\n<email body>.',
    'Do not invent email addresses, names, dates, facts, or commitments. Leave To blank unless the user supplied an address. Do not claim the email was sent.',
    `User request: ${input}`
  ].join('\n');
  let generated;
  if ((settings.coordinatorMode || 'openai') === 'openai' && settings.openaiKey) {
    const openai = createCoordinatorClient(settings);
    const response = await requestCoordinator(openai, settings, {
      model: settings.openaiModel || 'gpt-6.2-sol',
      instructions: 'Generate an unsent email draft. Follow the format exactly and do not send it.',
      input: prompt
    }, signal);
    generated = response.output_text;
  } else {
    if (!localAgent) throw new Error('Enable a local text worker or choose cloud coordinator mode to generate an email draft.');
    generated = await localChat(localAgent, [
      { role: 'system', content: 'Generate an unsent email draft. Follow the requested To/Subject/body format exactly. Never send it.' },
      { role: 'user', content: prompt }
    ], signal);
  }
  const parsed = parseEmailDraft(generated);
  const destination = outputDirectory(settings);
  await fsp.mkdir(destination, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const output = path.join(destination, `email-draft-${stamp}.eml`);
  const encodedSubject = /^[\x00-\x7F]*$/.test(parsed.subject)
    ? sanitizeHeader(parsed.subject)
    : `=?UTF-8?B?${Buffer.from(parsed.subject, 'utf8').toString('base64')}?=`;
  const message = [
    ...(parsed.to ? [`To: ${sanitizeHeader(parsed.to)}`] : []),
    `Subject: ${encodedSubject}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    parsed.body.replace(/\r?\n/g, '\r\n'),
    ''
  ].join('\r\n');
  await fsp.writeFile(output, message, { flag: 'wx', encoding: 'utf8' });
  await openWithDefaultApp(actions, output);
  return `Generated and opened an unsent email draft at ${output}. It has not been sent.`;
}

function parseEmailDraft(value) {
  const text = String(value || '').trim().replace(/^```(?:text)?\s*/i, '').replace(/\s*```$/, '');
  const to = text.match(/^To:\s*(.*)$/im)?.[1]?.trim() || '';
  const subject = text.match(/^Subject:\s*(.*)$/im)?.[1]?.trim() || 'Email draft';
  const bodyMatch = text.match(/^Body:\s*([\s\S]*)$/im);
  let body = bodyMatch?.[1]?.trim();
  if (!body) {
    const headerEnd = text.search(/\n\s*\n/);
    body = headerEnd >= 0 ? text.slice(headerEnd).trim() : text;
    body = body.replace(/^To:.*\n/im, '').replace(/^Subject:.*\n/im, '').trim();
  }
  if (!body) throw new Error('The email model returned an empty message body.');
  return { to, subject, body };
}

function sanitizeHeader(value) {
  return String(value || '').replace(/[\r\n\x00-\x1F\x7F]/g, ' ').trim();
}

function safeUserPath(input, fallback, workspaceDirectory) {
  const requested = input.match(/path\s*=\s*"([^"]+)"/i)?.[1] || fallback;
  if (!requested) throw new Error('A path="absolute path" argument is required.');
  const resolved = path.resolve(requested);
  const roots = [path.join(os.homedir(), 'Documents'), path.join(os.homedir(), 'Downloads'), workspaceDirectory].filter(Boolean).map(root => path.resolve(root));
  if (!roots.some(root => resolved === root || resolved.startsWith(`${root}${path.sep}`))) throw new Error('Directory tools only allow paths inside Documents, Downloads, or the selected workspace.');
  return resolved;
}

async function directoryList(input, workspaceDirectory) {
  const target = safeUserPath(input, workspaceDirectory || path.join(os.homedir(), 'Documents'), workspaceDirectory);
  const entries = await fsp.readdir(target, { withFileTypes: true });
  return [`Directory: ${target}`, ...entries.slice(0, 250).map(entry => `${entry.isDirectory() ? '[DIR]' : '[FILE]'} ${entry.name}`), entries.length > 250 ? `... ${entries.length - 250} more` : ''].filter(Boolean).join('\n');
}

async function directorySearch(input, workspaceDirectory) {
  const target = safeUserPath(input, workspaceDirectory || path.join(os.homedir(), 'Documents'), workspaceDirectory);
  const query = input.match(/query\s*=\s*"([^"]+)"/i)?.[1]?.toLowerCase();
  if (!query) throw new Error('directory_search requires query="filename text".');
  const matches = []; let visited = 0;
  async function walk(directory) {
    if (visited >= 5000 || matches.length >= 200) return;
    let entries; try { entries = await fsp.readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (visited++ >= 5000 || matches.length >= 200) break;
      const full = path.join(directory, entry.name);
      if (entry.name.toLowerCase().includes(query)) matches.push(full);
      if (entry.isDirectory() && !entry.isSymbolicLink()) await walk(full);
    }
  }
  await walk(target);
  return `Search: ${query}\nRoot: ${target}\n${matches.length ? matches.join('\n') : 'No matching names found.'}`;
}

async function fileRead(input, workspaceDirectory) {
  const target = safeUserPath(input, undefined, workspaceDirectory);
  const stat = await fsp.stat(target);
  if (!stat.isFile()) throw new Error('file_read requires a file path.');
  if (stat.size > 262144) throw new Error('file_read is limited to 256 KB text files.');
  const data = await fsp.readFile(target, 'utf8');
  if (data.includes('\u0000')) throw new Error('file_read supports text files only.');
  return `File: ${target}\n\n${data}`;
}

async function downloadOfficialBambuStudio() {
  const headers = { 'User-Agent': 'RelayDesk/1.0', Accept: 'application/vnd.github+json' };
  const releaseResponse = await fetch('https://api.github.com/repos/bambulab/BambuStudio/releases/latest', { headers });
  if (!releaseResponse.ok) throw new Error(`Official release lookup returned HTTP ${releaseResponse.status}`);
  const release = await releaseResponse.json();
  const asset = release.assets?.find(item => /^Bambu_Studio_.*\.exe$/i.test(item.name));
  if (!asset?.browser_download_url || !asset.digest?.startsWith('sha256:')) throw new Error('The official release has no checksummed Windows installer.');
  const parsed = new URL(asset.browser_download_url);
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com' || !parsed.pathname.startsWith('/bambulab/BambuStudio/releases/download/')) throw new Error('Refusing an unexpected download source.');
  const destination = path.join(os.homedir(), 'Downloads', asset.name);
  const temporary = `${destination}.relaydesk-part`;
  await fsp.mkdir(path.dirname(destination), { recursive: true });
  const response = await fetch(asset.browser_download_url, { headers, redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Installer download returned HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary));
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(temporary), hash);
  const actual = hash.digest('hex');
  const expected = asset.digest.slice(7).toLowerCase();
  if (actual !== expected) { await fsp.rm(temporary, { force: true }); throw new Error('Downloaded installer failed its official SHA-256 check.'); }
  await fsp.rename(temporary, destination);
  return `Downloaded the official Bambu Studio ${release.tag_name} Windows installer to ${destination}\nSHA-256 verified: ${actual}\nThe installer was not launched.`;
}

function calculate(expression) {
  const tokens = expression.match(/\d+(?:\.\d+)?|[()+\-*/]/g) || []; let index = 0;
  const atom = () => { const token = tokens[index++]; if (token === '(') { const value = add(); if (tokens[index++] !== ')') throw new Error('Mismatched parentheses'); return value; } if (token === '-') return -atom(); const value = Number(token); if (!Number.isFinite(value)) throw new Error('Invalid number'); return value; };
  const mul = () => { let value = atom(); while (tokens[index] === '*' || tokens[index] === '/') { const op = tokens[index++], right = atom(); value = op === '*' ? value * right : value / right; } return value; };
  const add = () => { let value = mul(); while (tokens[index] === '+' || tokens[index] === '-') { const op = tokens[index++], right = mul(); value = op === '+' ? value + right : value - right; } return value; };
  const value = add(); if (index !== tokens.length || !Number.isFinite(value)) throw new Error('Invalid calculation'); return value;
}
module.exports = { Orchestrator, PLAN_SCHEMA, coordinatorClientOptions, requestCoordinator };
