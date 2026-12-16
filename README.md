# RelayDesk

### A desktop workspace for coordinated AI teams

RelayDesk helps turn a goal into organized work. Describe what you want done, and an AI coordinator creates a plan, assigns suitable tasks to specialist models, tracks their progress, and brings their results together.

Think of it as a project lead working with a small team of AI specialists. Some models can run on your computer; you can also use a cloud model to coordinate the work.

## How it works

1. **Describe a goal** in Mission Control.
2. **Get a task plan** from a cloud or local coordinator.
3. **Run specialist tasks** with local text, vision, image, or embedding models.
4. **Follow progress** as tasks start, finish, or report errors.
5. **Review one combined result** prepared by the coordinator.

Tasks that depend on each other are run in order; independent tasks can run at the same time.

## What you can do

- Coordinate work with **OpenAI**, **OpenRouter**, **Google AI Studio (Gemini)**, or a local text model.
- Use local models for research assistance, analysis, coding, screenshot understanding, image generation, and embeddings.
- Attach an image to a mission and send it to a configured vision worker.
- See live task activity, elapsed time, errors, and the final response; stop a run when needed.
- Use built-in tools for calculations, local time, runner health, and selected file and desktop tasks.

Some built-in tools can open files or system settings. RelayDesk creates email drafts without sending them. Its desktop plan tool only proposes steps; it does not execute them. The desktop vision tool can inspect the primary display and move RelayDesk's separate cursor, but does not click.

## Getting started

### Requirements

- Node.js 20 or later
- A cloud API key and a model available to your account, or a compatible local model endpoint
- Windows PowerShell to use the included local model setup scripts

### Install and launch

From the project folder, run:

```powershell
npm install
npm run dev
```

You can also launch the app with `npm start`.

### Choose a coordinator

In RelayDesk, open **Settings**:

1. Choose **Cloud API** or **Local model**.
2. For a cloud coordinator, select **OpenAI**, **OpenRouter**, or **Google AI Studio (Gemini)**.
3. Enter your API key and a model ID available from that provider, then save.

Example model IDs:

| Provider | Example |
| --- | --- |
| OpenRouter | `qwen/qwen3.8-flash` |
| Google AI Studio (Gemini) | `gemini-4-hydrogen` |

Model availability can depend on the provider, account, and region. Check the provider's model list if an example is unavailable. A cloud coordinator sends the mission and worker results to the selected provider for planning or synthesis. With a local coordinator, those coordinator requests go to your configured local model instead.

## Optional: Run the bundled local models (Windows)

RelayDesk can use local models for specialist work. The setup script downloads llama.cpp and stable-diffusion.cpp runtimes and model files. Downloads can take time and use significant disk space.

Run these commands from the project folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup-local.ps1
powershell -ExecutionPolicy Bypass -File .\scripts\start-local-runners.ps1
```

The app's default local agent configuration uses these endpoints:

| Worker | What it does | Default endpoint |
| --- | --- | --- |
| Researcher | Finds facts and constraints from the provided task | `http://127.0.0.1:1234/v1` |
| Analyst | Compares options and identifies risks | `http://127.0.0.1:8000/v1` |
| Builder | Helps with code and implementation details | `http://127.0.0.1:8080/v1` |
| Desktop Vision | Interprets screenshots and desktop UI | `http://127.0.0.1:8090/v1` |
| Image Studio | Generates images | `http://127.0.0.1:7861/v1` |
| Quick Worker | Handles short, lightweight tasks | `http://127.0.0.1:8091/v1` |
| Semantic Index | Creates embeddings for search and retrieval | `http://127.0.0.1:8092/v1` |

In **Local agents**, you can enable or disable workers and edit their endpoint, model ID, name, or specialty. Other local services can be used if they expose compatible APIs, including LM Studio, llama.cpp server, vLLM, and TGI.

## Privacy and safety

- Cloud API keys are stored with Electron `safeStorage` when operating-system encryption is available. Keys are used by the Electron main process and are not included in packaged builds.
- In cloud-coordinator mode, the mission and worker results are sent to the selected provider. In local-coordinator mode, coordinator requests use the configured local endpoint.
- Local agent credentials are stored in the application's settings file. Keep local model services bound to `127.0.0.1` unless you have secured them appropriately.
- Directory tools are limited to Documents, Downloads, and the selected workspace. File reading is limited to text files.
- Email generation creates an unsent draft; it does not send email.
- Wi-Fi and hotspot tools can change system connectivity. Use them only when requested; Wi-Fi control may require administrator permissions.
- The official-download tool downloads the latest Bambu Studio Windows installer, verifies its published SHA-256 checksum, and does not launch it.

## Development

Run the tests:

```powershell
npm test
```

Build an unpacked app or installer:

```powershell
npm run pack
npm run dist
```

Build output is written to `dist/`. The Electron Builder configuration targets Windows (NSIS), macOS (DMG), and Linux (AppImage). The bundled local model setup scripts are Windows-specific.

## Project structure

```text
src/
  main.js          Electron main process and application services
  preload.js       Restricted bridge between the UI and main process
  renderer.js      User interface and settings
  orchestrator.js  Planning, task scheduling, workers, and built-in tools
scripts/
  setup-local.ps1          Downloads local runtimes and models
  start-local-runners.ps1  Starts local inference endpoints
tests/
  orchestrator.test.js
```
