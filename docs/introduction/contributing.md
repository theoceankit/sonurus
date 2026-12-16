---
sidebar_position: 3
sidebar_label: Contributing
---

# Contributing to Sonorus

{/* A copy of CONTRIBUTING.md at the repository root, which GitHub shows; change both. */}

This guide covers how to set up Sonorus for development, what a good change looks like and how it gets
merged. If you work with an AI coding tool, point it at [AGENTS.md](https://github.com/theoceankit/sonurus/blob/main/AGENTS.md): it holds the same rules
in a form agents read on their own.

## Before you start

- For a small fix, such as a typo or an obvious bug with a clear fix, open a pull request right away
- For anything larger, such as a new feature, a change in behavior, a refactor or a new dependency, open
  an issue first and say what you want to change and why. Sonorus has a fixed set of domain rules and a
  planned direction, so agreeing on the approach first saves you from rewriting a finished change

## Development setup

You need Python 3.12, Node.js 22.22.2 or later, ffmpeg and git.
[Developer setup](../environment/setup.md#developer-setup) has the full guide, GPU included. In short:

```bash
python3.12 -m venv .venv
.venv/bin/pip install torch==2.8.0 torchaudio==2.8.0 --index-url https://download.pytorch.org/whl/cpu
.venv/bin/pip install -r requirements.txt
.venv/bin/python scripts/fetch_nltk_data.py
npm ci
npm --prefix ui ci
```

No HuggingFace account or token is needed, because the diarization model is in the repository
(`models/speaker-diarization-community-1`). You download the transcription models in the app, in the
Models section of Settings.

### Running the app

```bash
npm run build:ui     # after every change to ui/; or npm run dev:ui for hot reload
npm start
```

This starts the backend too. A development build keeps its data in `~/.config/sonorus-dev` on Linux
(in Electron's `userData` folder on other systems), apart from an installed Sonorus. To run the backend
alone, for API work:

```bash
.venv/bin/uvicorn app.api.main:app --host 127.0.0.1 --port 8000 --timeout-graceful-shutdown 5
```

It keeps its data in `$SONORUS_DATA_DIR`, or in the current directory if that is unset. Point it at a
temporary directory, so you never work on your real recordings and speaker profiles.

## Tests

```bash
.venv/bin/python -m pytest tests/ -v      # Python
node --test 'tests/electron/*.test.js'    # Electron main process
node --test 'tests/build/*.test.js'       # build and packaging checks
npm --prefix ui test                      # UI
npm --prefix ui run typecheck
npm run test:e2e                          # built app end to end (needs ui/dist and a free port 8000)
```

The end-to-end tests need the full `.venv`, and CI does not run them, so run them yourself before a pull
request that changes the window.

All suites must pass before a pull request is merged. CI runs them without the ML libraries, which
`tests/conftest.py` replaces with stubs, so a test that passes in your full `.venv` can still fail there.
Before you open the pull request, run the suite in a venv with only the test requirements. It needs no
models either:

```bash
python3.12 -m venv .venv-test
.venv-test/bin/pip install -r requirements-test.txt
.venv-test/bin/python -m pytest tests/ -v
```

The [Testing overview](../testing/overview.md) has the details.

Quality tests run real models on meeting recordings and are opt-in. You only need them for changes to
transcription, diarization or speaker matching, see [Quality tests](../testing/quality.md).

## Making a change

1. **Branch from `main`**, named `type/short-description`: `fix/queue-retry-order`,
   `feat/export-srt`, `docs/gpu-setup`.
2. **Bug fixes start with a test** that fails without the fix. New behavior comes with tests too.
3. **Respect the domain rules.** Speaker memory is written in exactly one place, speaker ids are never
   display names, and a user's correction always beats automatic results. The full list is in
   [Invariants](../system/invariants.md) and [AGENTS.md](https://github.com/theoceankit/sonurus/blob/main/AGENTS.md#rules-that-must-hold). A pull
   request that breaks one will not be merged, even with passing tests.
4. **Check UI changes in the running app**, on a separate data directory, in every state you touched
   (empty, one item, many items, long names, narrow window). Tests do not cover layout. Components take
   their values from the tokens, see [Foundations](../ui/electron/foundations.md).
5. **Update the docs** in `docs/` when behavior changes, in the same pull request. Docs are in
   English and describe how the system works now, not plans or ideas. The docs site build must stay
   warning-free: `cd website && npm ci && npx docusaurus build`.
6. **No new network requests** without discussion. Sonorus is local-first, and every request it makes is
   listed in [Privacy](../privacy.md).

There is no linter or formatter. Match the style of the code around your change.

### Commits

One logical change per commit, written as a
[conventional commit](https://www.conventionalcommits.org/) with a scope:

```
fix(queue): keep a failed job at the end after a restart

The job store sorted by creation time, so a failed job moved back to its
original position when the backend restarted.
```

Common scopes: `ui`, `api`, `queue`, `electron`, `capture`, `mcp`, `notes`, `website`. The body
explains *why*, the diff already shows what.

## Pull requests

- Keep a pull request to one topic. Unrelated fixes go in their own pull request.
- In the description, say what changed and why, link the issue, and list how you tested it. For UI
  changes, add screenshots or a short recording.
- Say which platforms you tested on. Live recording and packaging behave differently on Linux, macOS
  and Windows. If you could test only one, say so, that is fine.
- Expect review comments. Push follow-up commits to the same branch, history is cleaned up on merge
  if needed.

## Using AI tools

AI coding tools are welcome. A few rules apply on top of everything above:

- **You are responsible for every line** you submit, whoever or whatever wrote it. Read and understand
  the whole diff before you open a pull request, and be ready to explain any part of it in review.
- **Run the tests and check the app yourself.** "The agent said the tests pass" is not testing.
- **Keep the scope you asked for.** Agents tend to reformat, rename or "improve" code around a change.
  Remove anything unrelated before you submit.
- **Do not let an agent invent behavior.** If it is unclear how something should work, ask in the
  issue instead of letting the tool guess.
- Point your tool at [AGENTS.md](https://github.com/theoceankit/sonurus/blob/main/AGENTS.md). Most tools read it on their own, for others add it to the
  tool's context or instructions file.

## Reporting bugs

First check [Known issues](../known-issues.md): the problem may already be described there, with a
workaround. If it is not, open an issue and say:

- which version of Sonorus and which system you use (the version is in Settings)
- what you did, what you expected and what happened
- what the log says, if it is relevant

The log is `sonorus.log` in the app's data folder: `~/.config/sonorus` on Linux,
`~/Library/Application Support/sonorus` on macOS and `%APPDATA%\sonorus` on Windows. From source, see
[Logging](../environment/logging.md).

Recordings and transcripts often hold private conversations, so please don't attach them to an issue. A
short synthetic clip that shows the problem works better.
