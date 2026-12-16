---
sidebar_position: 1
slug: /intro
---

# Get started

**Sonorus** is a desktop app that records meetings on your computer and turns them into transcripts split by speaker.

Your recordings, transcripts and notes stay on your machine. There is no account, no subscription and no cloud: Sonorus goes online only to download the speech recognition models you choose, and sends nothing you record anywhere. The [Privacy](../privacy.md) page explains when it goes online and why.

Sonorus is open source: its code is on [GitHub](https://github.com/theoceankit/sonurus), so you can check for yourself what it does with your data.

## Why Sonorus?

Four things set Sonorus apart:

- it records any call, with no bot in the meeting
- it learns people's voices and recognizes them in every later call
- it works with your AI agents
- it keeps everything on your computer

### Records any call

Sonorus records your microphone and the system audio itself, so it works with Zoom, Google Meet, Teams or any other call app, and no bot joins the meeting. It notices when a call starts and offers to record it. Recordings you already have can be imported as audio files.

Please let everyone in the call know you're recording: it's a matter of respect, and in some places a legal requirement.

### Knows who is speaking

Sonorus builds a memory of the voices you meet. You name a speaker the first time, and from then on it names them for you in every new recording. Corrections teach it, so it gets more accurate with each call.

### Works with your AI agents

Connect Claude Code, Codex, Grok Build or any other agent that supports [MCP](../api/mcp.md), and ask it to summarize a meeting, write minutes or find what was decided. Its summaries and minutes go straight into the recording's notes, next to the transcript.

### Private by default

Sonorus records, transcribes and recognizes voices right on your computer, and everything stays there. The models it uses work offline. The speech models are downloaded once, and the voice model comes with the app.

The one exception is an AI agent, if you connect one: it reads your transcripts and may send them to its provider.

Read more on the [Privacy](../privacy.md) page.

### Also in the app

- Live captions in the app while you record a call
- Edit the transcript as you listen, highlight what matters and add comments
- Meeting notes in Markdown, with timecodes and quotes from the transcript
- Search across transcripts and notes, by speaker and date
- Export to text, Markdown, JSON or MP3

## Install

Download the latest version for your system from GitHub:

- **[macOS](https://github.com/theoceankit/sonurus/releases/latest)** (Apple Silicon): `Sonorus-<version>-arm64.dmg`
- **[Windows](https://github.com/theoceankit/sonurus/releases/latest)** 10 or 11: `Sonorus.Setup.<version>.exe`
- **[Linux](https://github.com/theoceankit/sonurus/releases/latest)** (x86_64): `Sonorus-<version>.AppImage`

macOS and Windows may not let Sonorus open the first time, because it comes from an independent developer. The guide for [macOS](../build-and-install/macos.md#install), [Windows](../build-and-install/windows.md#install) or [Linux](../build-and-install/linux.md#install) shows how to open it anyway.

## Where to go next

- [Privacy](../privacy.md): when Sonorus goes online, and where your data lives.
- [Known issues](../known-issues.md): known problems and how to get around them.
- [For developers](for-developers.md): how Sonorus is built, to build it from source or change it.
- Something missing or not working? [Open an issue](https://github.com/theoceankit/sonurus/issues) on GitHub.
