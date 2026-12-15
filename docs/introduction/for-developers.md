---
sidebar_position: 2
---

# For developers

Where to start to build Sonorus from source, understand how it works or change it. What the app does for its users is on [What is Sonorus?](intro.md).

## How it is built

Sonorus is an Electron window with a React and TypeScript UI over a local FastAPI backend. The backend runs the models — WhisperX for speech recognition, PyAnnote for diarization and voice recognition — in a child process, and keeps transcripts, notes, the search index and speaker memory in one SQLite file. Everything runs on the user's machine.

A recording goes from the import or the live recording into the transcription queue, then through the pipeline: transcription, speaker embeddings, matching voices to known speakers, the transcript. Only then is speaker memory updated, and the user's corrections in the editor always win. [Architecture](../system/architecture.md) has the stack, the processes and this path in detail.

## Run it from source

Python 3.12, Node.js 22.22.2+ and ffmpeg. [Setup → Developer setup](../environment/setup.md#developer-setup) has the commands and the first start; [Build and install](/category/build-and-install) builds the installer for each operating system. [CONTRIBUTING.md](https://github.com/theoceankit/sonurus/blob/main/CONTRIBUTING.md) says how to send a change.

## What is in the docs

| Section | What it covers |
|---|---|
| [System](../system/architecture.md) | The architecture, the lifecycles of recordings and jobs ([State machine](../system/state-machine.md)) and the rules that must hold ([Domain invariants](../system/invariants.md)) |
| [Data models](../data-models.md) | What is stored and the database schema |
| [API](../api/endpoints.md) | The REST and WebSocket endpoints and the [MCP server](../api/mcp.md) |
| [Services](/category/services) | One page per service class of the backend |
| [Controllers](../controllers/TranscriptionController.md) | The controller that runs the ML pipeline of a queued job |
| [UI](../ui/electron/overview.md) | The Electron window and every screen |
| [Environment](../environment/setup.md) | Setup, [configuration](../environment/configuration.md), dependencies and logging |
| [Testing](../testing/overview.md) | The test suites, CI and the [quality tests](../testing/quality.md) on real recordings |
| [Distribution](../distribution/packaging.md) | Packaging the installers and [releasing](../distribution/releasing.md) |
| [Third-party components](../third-party-components.md) | Parts made by others that ship inside the app, with their licences |
