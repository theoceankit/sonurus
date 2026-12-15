---
sidebar_position: 1
slug: /intro
---

# Get started

**Sonorus** is a desktop app that records meetings on your computer and turns them into transcripts split by speaker.

Your recordings, transcripts and notes stay on your machine. There is no account, no subscription and no cloud: Sonorus goes online only to download the speech recognition models you choose, and sends nothing you record anywhere. The [Privacy](../privacy.md) page lists every request it makes.

Sonorus is open source: its code is on [GitHub](https://github.com/theoceankit/sonurus), so you can check for yourself what it does with your data.

## What you can do with it

### Record a call or import a file

Record your microphone and the system audio from the app itself: no bot joins your meeting, so it works with any call app. Sonorus notices when a call starts and offers to record it, and offers to stop when the call ends. Recordings you already have can be imported as audio files. A recording can be linked to its event in your calendar, with the people who were invited.

### Know who said what

Sonorus splits every recording by speaker. Name a voice, and later recordings put that name on it by themselves; a voice that only seems to match is offered for you to confirm. When a speaker is wrong, you reassign the turn, and Sonorus learns from your correction.

### Read, fix and take notes

Play the recording from any paragraph and fix the text and who said what as you listen. Highlight the words that matter and comment on them. Each recording has Markdown notes with timecodes and speaker mentions. Search finds words across transcripts, titles and notes, and narrows them by speaker and date.

### Hand it to your AI agent

Turn on the [MCP server](../api/mcp.md) and connect an agent such as Claude Code. Ask it to summarize a meeting or write minutes: it reads your recordings and writes its notes next to them in the app. Everything stays on your computer, as the agent talks to Sonorus locally.

## Is it for you?

Sonorus fits if you:

- record your own calls and meetings and want them searchable;
- want to know who said what, across many recordings, without naming the same people each time;
- prefer your recordings never to leave your computer.

It may not fit if you:

- need it on a phone or a tablet: Sonorus is a desktop app for Linux, macOS and Windows;
- have an Intel Mac: the macOS build runs only on Apple Silicon;
- record in a language without an alignment model: Whisper recognizes about 100 languages, Sonorus transcribes the 40 that have one ([Known issues](../known-issues.md#recordings-in-a-language-without-an-alignment-model-are-not-transcribed)).

## Supported platforms

| Platform | System | Installer | GPU acceleration |
|---|---|---|---|
| Linux | x86_64 with glibc 2.28 or later | AppImage | NVIDIA, downloaded in Settings |
| macOS | Apple Silicon, macOS 14.2 or later | DMG | No: CPU only, CUDA is not available on macOS |
| Windows | Windows 10 or 11, x64 | Setup EXE | NVIDIA, downloaded in Settings |

The installed app takes about 3 GB on disk, and a Whisper model from 39 MB (Tiny) to 1.55 GB (Large v3) more. Without a GPU every platform transcribes on the CPU, more slowly. GPU acceleration needs an NVIDIA card with compute capability 7.0 or newer and driver 570 or newer ([GPU acceleration](../environment/setup.md#gpu-acceleration)).

## First steps

1. **Download the installer** for your system from [GitHub Releases](https://github.com/theoceankit/sonurus/releases).
2. **Install it** and open it once past the system's warning: the builds are not signed with a developer certificate, so macOS Gatekeeper and Windows SmartScreen stop the first launch ([how to get past it](../known-issues.md#gatekeeper--smartscreen-warnings)). Step-by-step guides: [Linux](../build-and-install/linux.md#install), [macOS](../build-and-install/macos.md#install), [Windows](../build-and-install/windows.md#install).
3. **Download a Whisper model** in Settings → Models. Larger models are more accurate and slower. The speaker model comes with the app, and no account or token is needed.
4. **Record or import.** Press **+** for a new recording, or drop audio files on the window. When the recording stops, it is transcribed in the background.
5. **Name the speakers** in the transcript. The next recording with the same voices names them for you.

## Where to go next

- [Privacy](../privacy.md): every network request Sonorus makes, and where your data lives.
- [Known issues](../known-issues.md): known problems and how to get around them.
- [For developers](for-developers.md): how Sonorus is built, to build it from source or change it.
- Something missing or not working? [Open an issue](https://github.com/theoceankit/sonurus/issues) on GitHub.
