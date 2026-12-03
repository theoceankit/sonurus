---
sidebar_position: 1
---

# Introduction

## What is Sonorus?

**Sonorus** is a desktop app that transcribes meetings and other recordings on your own computer and remembers who speaks in them. Once you name a voice, Sonorus recognizes it in later recordings. Audio, transcripts and speaker profiles never leave the machine: the app goes online only to download what it needs to run ([Privacy](privacy.md)).

The source is on [GitHub](https://github.com/theoceankit/sonurus).

---

## Features

### Private by design

Everything runs on your computer, with no subscription and no cloud. Audio, transcripts and speaker profiles never leave the machine: Sonorus goes online only to download its models, then works offline ([Privacy](privacy.md)).

### Knows who is speaking

Sonorus splits every recording by speaker. Name a voice once, and Sonorus recognizes it in every recording after that.

### Records without a meeting bot

Recording starts in the app itself: no bot joins your meeting. Sonorus records your microphone and the system audio, so it works with any call app. It notices when a call starts and offers to record it, and when the call ends it offers to stop the recording.

### Works with your AI agent

Connect any agent that supports MCP, such as Claude Code, and ask it to analyse your meetings or write minutes. Its notes show up next to the recording in the app. You can also send the same data into your own knowledge base, to-do list or any other tool.

### And also

- Import audio files you already have
- Edit the transcript while the recording plays, and fix who said what
- Markdown notes with timecodes and speaker mentions
- Search across transcripts, titles and notes
- A transcription queue that runs in the background
- GPU acceleration on NVIDIA cards

---

## Supported platforms

| Platform | System | Installer | GPU acceleration |
|---|---|---|---|
| Linux | x86_64 with glibc 2.28 or later | AppImage | NVIDIA, downloaded in Settings |
| macOS | Apple Silicon, macOS 14 or later | DMG | No: CPU only, CUDA is not available on macOS |
| Windows | Windows 10 or 11, x64 | Setup EXE | NVIDIA, downloaded in Settings |

Without a GPU every platform transcribes on the CPU, more slowly. GPU acceleration needs an NVIDIA card with compute capability 7.0 or newer and driver 570 or newer ([GPU acceleration](environment/setup.md#gpu-acceleration)).

---

## Get started

- **Install the app.** Download the installer from [GitHub Releases](https://github.com/theoceankit/sonurus/releases) or build it yourself: [Build and install](/category/build-and-install) has a guide for each operating system. The installer includes everything the app needs, the speaker diarization model included; Whisper and alignment models are downloaded in Settings → Models.
- **Run from source.** For development: Python, Node.js and the first start in [Setup → Developer setup](environment/setup.md#developer-setup).

---

## For developers

Sonorus is an Electron window with a React and TypeScript UI over a local FastAPI backend that runs the models and keeps everything in SQLite. Start with [Architecture](system/architecture.md): the stack, the processes and the path of a recording through the pipeline. Then:

- [Data Models](data-models.md) and [Domain Invariants](system/invariants.md): what is stored and the rules that must hold.
- [API endpoints](api/endpoints.md), [Services](/category/services) and [MCP server](api/mcp.md): the backend.
- [Electron UI](ui/electron/overview.md): the window and every screen.
- [Testing](testing/overview.md) and [Configuration](environment/configuration.md).
- [CONTRIBUTING.md](https://github.com/theoceankit/sonurus/blob/main/CONTRIBUTING.md): how to send a change.
