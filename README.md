# RelayDesk

A desktop control plane where an OpenAI model plans and synthesizes work while local Hugging Face models execute specialist tasks. The interface exposes the plan, parallel runners, streaming activity, failures, timing, health checks, and final output.

Included local specialists: Qwen text research, SmolLM analysis, Qwen Coder building, SmolVLM-500M screenshot understanding, and a stable-diffusion.cpp image worker. Deterministic tools include calculation, local time, runner health, and a non-executing approval-gated desktop plan.

## Run it

Requirements: Node.js 20+ and one or more OpenAI-compatible local inference servers.

```powershell
npm install
npm start
```

To install the tested local llama.cpp runtime and three compact GGUF workers, then start their APIs:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/setup-local.ps1
powershell -ExecutionPolicy Bypass -File scripts/start-local-runners.ps1
```

Open **Settings**, choose **Cloud API** and select **OpenAI**, **OpenRouter**, or **Google AI Studio (Gemini)**, add that provider's API key, and save. For OpenRouter, enter a model ID from its catalog (for example, `qwen/qwen3.8-flash`). For Google AI Studio, use a Gemini API model ID such as `gemini-4-hydrogen`. Then open **Local agents** and point each runner at a local `/v1` endpoint and its loaded Hugging Face model ID. LM Studio, llama.cpp server, vLLM, and TGI can all expose compatible APIs (configuration varies by server).

The cloud coordinator key is stored with Electron `safeStorage` when OS encryption is available. It is used only from the Electron main process. Local endpoint credentials remain in the application settings file; keep those endpoints bound to localhost.

## Architecture

- OpenAI or OpenRouter Responses API, or Gemini Chat Completions API: creates a schema-constrained dependency graph and synthesizes worker results.
- Local runners: call `/v1/chat/completions` with streaming enabled.
- Scheduler: runs dependency-ready tasks concurrently and blocks tasks until prerequisites finish.
- Electron security: isolated renderer, preload bridge, no Node.js access in the UI.

## Package a desktop installer

```powershell
npm run dist
```

Installers are emitted to `dist/`. No API key is bundled.
