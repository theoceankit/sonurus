---
sidebar_position: 2
---

# For developers

Build Sonorus from source, learn how it works and change it. If you just want to use the app, start with [Get started](intro.md).

## How it works

Sonorus is an Electron window with a React and TypeScript UI over a local FastAPI backend. The backend runs WhisperX to transcribe speech and PyAnnote to tell speakers apart and recognize voices, in a separate process, and keeps all its data in one SQLite file on the user's machine.

A recording, imported or recorded live, waits in the transcription queue, then goes through the pipeline: speech to text, voice embeddings, matching voices to known speakers. Speaker memory is updated only at the end, and the user's corrections in the editor always win. [Architecture](../system/architecture.md) shows the stack, the processes and this path in detail.

## Build and contribute

You need Python 3.12, Node.js 22.22.2 or later, ffmpeg and git.

- [Developer setup](../environment/setup.md#developer-setup) installs everything and starts the app in dev mode
- [Build and install](/category/build-and-install) builds the installer for Linux, macOS or Windows
- [Contributing](contributing.md) explains how to send a change

## Where to go next

- [Domain invariants](../system/invariants.md) lists the rules every change must keep
- [API](/category/api) covers the REST and WebSocket endpoints and the MCP server
- [Privacy](../privacy.md) names every server the app contacts, and why
- [Testing](../testing/overview.md) explains the test suites and how to run them
