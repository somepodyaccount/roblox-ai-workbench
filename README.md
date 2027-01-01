# Roblox AI Workbench

**Experimental Windows desktop workbench for original Roblox development with multiple AI models.**

This independent, community-oriented project brings role-based AI planning, reference analysis and controlled Roblox Studio MCP operations into one desktop workflow. The aim is to make iterative game development more accessible to individual creators while preserving their existing projects and choice of model providers.

## Current release: 2.0.1 (development preview)

The desktop UI is currently in Finnish. This repository contains the Windows Forms source and Node.js engine, not a precompiled executable or any proprietary AI model.

- Add local image and video references, or write your own game brief.
- Analyze references with a local Ollama model (Qwen), with optional selected AI reviewers.
- Coordinate world-building, gameplay, UI, VFX and QA tasks.
- Target an existing Roblox Studio place through MCP; inspect it before changes.
- Use optional Codex, Gemini, DeepSeek and OpenRouter integrations subject to availability, account access and explicit user consent.
- Use Claude Free as manual feedback; automated Claude Code is not enabled in the native 2.0.1 workflow.
- Report actual tool operations and smoke-test results. A complete, bug-free game is not guaranteed.

## Requirements

- Windows with .NET Framework 4.8 and its C# compiler
- Node.js 18 or newer (a supported LTS release is recommended)
- Roblox Studio with a compatible MCP connection configured
- Ollama with a compatible local Qwen model (the current configuration uses `qwen3.5:9b`)
- FFmpeg for video references
- Optional: supported CLI tools and accounts for additional AI providers

Third-party services and models have their own licensing, terms, usage limits and possible charges. They are not included or licensed under this repository's MIT license.

## Build and launch

1. Download or clone this repository into a writable folder.
2. Install the prerequisites from their official sources. Review the build script before running it.
3. Run `ASENNA-TYOPOYTA.cmd` from the source directory. It builds the Windows executable after running the Node.js tests, and copies a local runtime into `native-engine`. It does not modify an existing Workbench installation.
4. Open `Roblox-AI-Workbench.exe` manually. Select your project folder. Use a disposable or backed-up Roblox place in Edit mode while evaluating the software.
5. Configure the providers and review permission prompts. Cloud sharing is optional; do not enter credentials you do not own.

The application can launch installed Studio and Ollama. Some approved setup operations can download models or install optional tools. Check the runtime report before proceeding.

To run just the engine tests:

```sh
cd engine
npm test
```

The tests use mocks for external model providers/MCP. Passing them does not establish that a real Windows Studio session, account or model configuration works. The standalone build script in this preview has been reviewed but still requires a real Windows run.

## Architecture

- `Workbench.cs`: native Windows Forms application.
- `engine/server.js`: local Node.js backend.
- `engine/team-agent.js`: task orchestration, reference analysis and Studio workflow.
- `engine/team-providers.js`: provider selection and peer reviews.
- `engine/studio-session.js`: Studio MCP session validation and call handling.
- `engine/desktop-setup.js` and `engine/team-setup.js`: provider readiness/setup.

The native client launches its backend bound to loopback with a per-run token. Use the native client, not the standalone legacy HTTP server, for routine use. Never expose the backend to the internet.

## Known limitations and roadmap

This is early-stage software, not a production-ready autonomous development platform.

- Reference imports can duplicate identical files. Content-hash deduplication and analysis caching are planned.
- Video analysis samples frames and does not fully analyze audio or continuous motion.
- Full build workflows may be slow. A focused quick-command mode and better progress/cancellation handling are planned.
- Role prompts exist; deeper role-specific documentation, project memory and quality gates are planned.
- Blender-based original asset generation and a verified Studio import pipeline are planned, not complete.
- Live Studio MCP work and Windows UI responsiveness need further end-to-end testing.
- Automated Claude Code support is not part of this native release.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Finnish installation/context notes from the original release are preserved in [README.fi.md](README.fi.md); the standalone build above supersedes its old, machine-specific update procedure.

This project is independent and is not affiliated with Roblox, Anthropic, Google, OpenAI, OpenRouter, Ollama or Blender. Use references for original creations or materials you have permission to reproduce.

## License

MIT for the repository's original code and documentation. No third-party trademarks, AI models, game assets or external services are included in this grant. See [LICENSE](LICENSE).
