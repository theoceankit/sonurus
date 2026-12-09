---
sidebar_position: 1
---

# Packaging

How Sonorus is assembled into distributable installers. Step-by-step building and installing per
operating system: [Build and install](../build-and-install/linux.md) (Linux, macOS, Windows).

---

## Architecture

The packaged app consists of two parts bundled together by `electron-builder`:

```
Sonorus.app (or .exe / .AppImage)
  ├── Electron runtime + main process (electron/)
  ├── ui/dist/                     ← the UI's build, which the window loads
  └── resources/backend/           ← extraResources
        ├── python-dist/           ← python-build-standalone + every backend library (CPU)
        │   └── nltk_data/         ← NLTK punkt_tab sentence data for alignment
        ├── app/                   ← Python source (FastAPI app)
        ├── models/speaker-diarization-community-1/
        │                          ← the diarization model, with LICENSE, NOTICE and SHA256SUMS
        └── bin/ffmpeg             ← ffmpeg binary (ffmpeg-static)
```

The installer is self-contained: the app installs nothing on first launch and needs no internet to
start. The diarization model is part of it; only Whisper and alignment models are downloaded later,
on demand (Settings → Models).

User data lives outside the bundle in `app.getPath('userData')` and is never packaged:

```
~/.config/Sonorus/               (Linux — similar on macOS/Windows)
  .models/                       ← ML model weights (downloaded on demand)
  speaker_memory.db              ← transcripts + speaker memory
  recordings/                    ← live recordings + copies of imported audio
  settings.json                  ← user settings
  sonorus.log                    ← app log: main process + backend stderr
  sonorus.log.1                  ← the previous app log (rotated over 5 MiB)
```

---

## Build pipeline

### 1. Bundle backend (`scripts/bundle-backend.js`)

Assembles `backend-dist/` for the current platform:

1. Downloads `python-build-standalone` (cached in `backend-dist/`) and extracts it into `python-dist/` —
   from scratch on every run, so libraries of an older lock never linger.
   On Windows it then copies the Microsoft Visual C++ 2015–2022 runtime (`msvcp140*.dll`,
   `vcruntime140*.dll`, `concrt140.dll`, `vcomp140.dll`) from the build machine's `System32` next to
   `python.exe`, see [Visual C++ runtime](#visual-c-runtime-windows).
2. Installs every library from the platform's lock file into the interpreter's own `site-packages`:
   `pip install --no-deps --require-hashes --only-binary=:all: -r locks/packaged-<platform>-<arch>.txt`.
   Nothing is resolved at build time — the lock is installed exactly.
3. Removes what the backend never runs (`pruneSitePackages()`): every directory named `tests` or
   `test` inside a library, `torch/include` (C++ headers) and the test programs in `torch/bin`
   (`test_*`, `tutorial_*`, `*Test`, `protoc*`; `torch_shm_manager` stays). Matched by name only,
   since `torch/bin` differs per platform. About 225 MiB on Linux.
4. Installs NLTK's `punkt_tab` sentence data (all 19 languages, ≈ 11 MB) into `python-dist/nltk_data`
   by running `scripts/fetch_nltk_data.py` with the bundled Python. WhisperX alignment splits
   sentences with it and would otherwise download it from GitHub into `~/nltk_data` on the first
   alignment. The archive is pinned to a commit of `nltk/nltk_data`, checked against its sha256 and
   cached in `backend-dist/` (`*.zip` is left out of the installers). The pipeline process reads NLTK
   data only from there (`app/nltk_data.py`); a missing file fails the job with a clear error, never a
   download.
5. Copies `app/`, and next to it the diarization model `models/speaker-diarization-community-1`
   (pyannote, CC BY 4.0, ≈ 33 MB), which is committed to the repository without Git LFS. Only the
   files `SHA256SUMS` lists go, with `LICENSE`, `NOTICE` and the sums; a file that differs from its
   sum (a broken checkout, a Git LFS pointer) or a missing `NOTICE` stops the build
   (`copyDiarizationModel()`, checked by `tests/build/diarization-model.test.js`). The backend loads
   the model from there (`app/diarization_model.py`), the same path relative to `app/` as in a source
   checkout. Updating the model means committing the files of a new revision with new sums, `NOTICE`
   and the [Third-party components](../third-party-components.md) page.
6. Precompiles all Python code with `compileall --invalidation-mode unchecked-hash`. Such `.pyc` files
   are never revalidated against source timestamps, so they are used as is inside the read-only
   AppImage / `.app` and after the NSIS installer copies the files.
7. Copies the `ffmpeg` binary.
8. Copies the platform's GPU manifest (`locks/gpu-<platform>-<arch>.json`) to
   `backend-dist/gpu-manifest.json` — Linux and Windows only, see [GPU manifests](#gpu-manifests).

```bash
node scripts/bundle-backend.js
node scripts/check-bundled-imports.js   # the bundled backend still imports, punkt_tab loads (CI runs it after bundling)
```

`scripts/check-bundled-imports.js` runs the bundled interpreter, imports the API, the pipeline child
process and the libraries it runs (`whisperx` with alignment and diarization, `faster_whisper`,
`pyannote.audio` and its diarization and verification pipelines), and fails when one of them does not
import or when a package of `EXCLUDED_PACKAGES` is installed. Every CI build job runs it right after
bundling, before electron-builder. Imports done inside functions (when models load) are not covered —
a transcription on a built app is.

Python version: **3.12.10** (release 20250517 from `indygreg/python-build-standalone`).

Build platforms (one lock file each):

| Key | Installer |
|---|---|
| `darwin-arm64` | macOS Apple Silicon (`.dmg`), macOS 14.2 or later |
| `win32-x64` | Windows 64-bit (`.exe`, NSIS) |
| `linux-x64` | Linux 64-bit (`.AppImage`) |

The cached Python tarball stays out of the installers (`!*.tar.gz` filter in `package.json`).

#### Visual C++ runtime (Windows)

The Windows wheels (PyTorch, CTranslate2, ONNX Runtime, …) link against the Microsoft Visual C++
2015–2022 runtime. The Python archive carries only `vcruntime140.dll` and `vcruntime140_1.dll`, and a
clean Windows has no `msvcp140.dll`: without it `torch\lib\c10.dll` fails to load
(`[WinError 126]`) and every transcription fails. The build therefore ships the runtime app-locally —
the DLLs in `python-dist\` are found by the loader as the application directory of `python.exe` — so
users install no `vc_redist`. The two `vcruntime140*.dll` of the archive are replaced as well, so the
C runtime is never older than the C++ library.

The build machine needs the runtime installed (GitHub's Windows runners have it); without it
`bundle-backend.js` stops and names the missing DLLs. Install it with
[`vc_redist.x64.exe`](https://aka.ms/vs/17/release/vc_redist.x64.exe).

### 2. Native binaries: system audio helpers (macOS, Windows)

macOS system audio capture uses a Swift binary built from `native/macos/sonorus-capture/main.swift`: a Core Audio process tap (macOS 14.2 and newer), and the microphone through AVCaptureSession. It is compiled with `swiftc` (part of Xcode Command Line Tools):

```bash
xcode-select --install   # one-time, if not already installed
npm run build:capture    # compiles → electron/resources/mac/sonorus-capture
```

`scripts/build-capture-mac.js` compiles for arm64 with `-target arm64-apple-macos<version>`, the version taken from `build.mac.minimumSystemVersion`: without `-target`, `swiftc` makes the macOS it runs on the helper's minimum, and a helper built on macOS 26 does not start on older systems. After compiling, the script reads the binary's minimum back with `vtool -show-build` and fails if it is higher than `minimumSystemVersion`. `npm run build:mac` calls this step automatically. The tap records under the System Audio Recording permission of Sonorus, which the system asks for only because `build.mac.extendInfo` puts `NSAudioCaptureUsageDescription` in `Info.plist` (next to `NSMicrophoneUsageDescription`); without it the tap records silence. `build.mac.minimumSystemVersion` (`LSMinimumSystemVersion`) is 14.2, the first macOS with process taps.

Windows system audio uses a C++ WASAPI loopback helper built from `native/windows/sonorus-capture/main.cpp`:

```bash
npm run build:capture:win   # compiles → electron/resources/win/sonorus-capture.exe
```

`scripts/build-capture-win.js` uses MSVC on Windows (Visual Studio Build Tools, C++ workload; static C runtime) and mingw-w64 elsewhere. Without any compiler it keeps a helper already in `electron/resources/win/` that is newer than the source, e.g. one cross-compiled on Linux and copied in. `npm run build:win` calls this step automatically. Linux needs no native binary (`parec`). See [AudioCaptureService](../services/AudioCaptureService.md#sonorus-captureexe--windows-wasapi-helper).

### 3. electron-builder

Packages the Electron app + `backend-dist/` into the final installer:

```bash
npm --prefix ui ci   # once: dependencies of the UI
npm run build:mac    # build:capture → build:ui → bundle-backend.js → electron-builder
npm run build:win    # build:capture:win → build:ui → bundle-backend.js → electron-builder (x64)
npm run build:linux  # build:ui → bundle-backend.js → electron-builder (x64)
```

Output goes to `dist/`.

Of the [UI](../ui/electron/overview.md) only `ui/dist` is listed in `build.files`, so its sources, tooling and Storybook stay out; `electron/**/*` holds only the main process. Every CI build job runs `node scripts/check-packaged-ui.js dist` after electron-builder, which reads `app.asar` and fails if `ui/dist/index.html` is missing or anything else from `ui/`, a story, Storybook or the old renderer (`electron/renderer/`, `electron/assets/icons/`) got in. `build-mac` also checks the signature of the app in the `.dmg` ([Code signing](#macos-ad-hoc-signature)).

---

## Python packages (lock files)

`requirements.packaged.txt` lists the direct dependencies of the packaged backend (not `requirements.txt`):

- PyTorch comes from `https://download.pytorch.org/whl/cpu` — **CPU only** (`+cpu` builds; macOS uses
  the PyPI wheels, which are CPU-only)
- Dev dependencies (`pytest`, etc.) are excluded

`locks/packaged-<platform>-<arch>.txt` pin every library — direct and transitive, except the
[excluded packages](#excluded-packages) — with hashes, one file per build platform. The same app version therefore always ships the same libraries. The macOS
lock targets macOS 14 (the oldest macOS with `onnxruntime` wheels); system audio raises the minimum
of the packaged app to macOS 14.2 (`build.mac.minimumSystemVersion`).

To change a dependency, edit `requirements.packaged.txt`, regenerate the locks and commit both:

```bash
node scripts/lock-backend.js   # needs uv on PATH, or UV=/path/to/uv
```

The script runs `uv pip compile` once per build platform (`--python-platform`, `--generate-hashes`,
`--no-emit-package` for each excluded package).
`tests/build/` checks that the locks exist for every build platform, pin every package with a hash,
match `requirements.packaged.txt`, contain no CUDA packages and no excluded package, and that the GPU
manifests match the bundled `torch`.

### Excluded packages

`EXCLUDED_PACKAGES` in `scripts/lock-backend.js` lists transitive dependencies left out of every
installer. The backend never imports them, and the libraries that do import them fall back when they
are missing:

| Packages | Required by | Why it can go |
|---|---|---|
| `triton` (Linux only, ≈ 900 MB) | whisperx | torch only probes for it (`torch.utils._triton`); it is needed for `torch.compile` on a GPU |
| `torchvision` | whisperx | torchmetrics imports it only if installed |
| `matplotlib`, `contourpy`, `cycler`, `fonttools`, `kiwisolver` | pyannote-audio | plots in training code; torchmetrics imports it only if installed |
| `rich`, `pygments` | pyannote-audio | console progress bars (`ProgressHook`, training); lightning imports it only if installed |

Packages that a library imports without a fallback stay, even when the backend does not use them:
`optuna` (`pyannote.pipeline`), `opentelemetry-*` (pyannote telemetry), `sympy` and `networkx`; `nltk`
is used by the whisperx alignment (its `punkt_tab` data is bundled, step 4 above). `markdown-it-py` and `mdurl`, which come with `rich`, stay too: the backend reads notes written as Markdown ([Note Markdown](../services/NoteMarkdown.md)). To exclude another package, add it to the list, regenerate the
locks and check that `scripts/check-bundled-imports.js` passes on a bundle and that a built app
transcribes.

### GPU manifests

The installers stay CPU-only. GPU acceleration on Linux and Windows is an optional download inside
the app (the CUDA build of PyTorch, [GPU acceleration](../ui/electron/gpu-acceleration.md)), described per platform by `locks/gpu-<platform>-<arch>.json`
(`GPU_TARGETS`: `linux-x64`, `win32-x64`; macOS has no CUDA). `scripts/lock-backend.js` writes them
together with the locks:

1. Switches `requirements.packaged.txt` to the cu128 builds (`+cpu` → `+cu128`, index `whl/cu128`).
2. Resolves it with `uv pip compile --format pylock.toml`, every package except the CUDA family
   (`torch`, `torchaudio`, `torchvision`, `torchcodec`, `triton`, `nvidia-*`) constrained to the
   version in the CPU lock. Without the constraints unrelated packages (e.g. `starlette`) drift to newer
   versions.
3. Keeps only the packages that differ from the CPU lock — on Linux the torch family, `triton` and the
   `nvidia-*-cu12` libraries (≈ 3.9 GB); on Windows `torch`, `torchaudio`, `torchvision`, with the CUDA
   libraries inside the `torch` wheel (≈ 3.5 GB). The excluded packages outside the CUDA family come
   back in this resolution and are skipped; `triton` and `torchvision` belong to the CUDA family and
   stay in the download. Any other package outside the CUDA family fails the script.
4. Writes each package's wheel for the platform: `name`, `version`, `url`, `sha256`, `size` (from the
   lock, else a `HEAD` request).

The manifest also carries `torch` (`2.8.0+cu128`), `base_torch` (the bundled version without the
local tag), `cuda` (`12.8`), `min_driver` (`570`, the oldest NVIDIA driver for CUDA 12.8),
`min_compute_capability` (`7.0`, the oldest GPU the cu128 wheels support) and `total_size`.

---

## Installer size

The bundled libraries make the installers large (Linux AppImage ≈ 700 MiB, ≈ 33 MB of it the diarization model). GitHub Releases refuses
assets over 2 GiB, so every CI build job runs `node scripts/check-installer-size.js dist` after
electron-builder and fails when an installer exceeds **1900 MiB**.

---

## Icons

The app icon has two masters, both 1024×1024 PNG with the quill on a light plate. They differ only in the
plate size, because the platforms reserve different margins:

| Master | Plate | Used for |
|---|---|---|
| `electron/assets/icon-macos.png` | 824×824, margin 100 (Apple icon grid; the margin holds the shadow) | `build/icons/icon.icns` |
| `electron/assets/icon.png` | 896×896, margin 64, 8 px above centre (room for the shadow) | `build/icons/icon.ico`, `build/icons/linux/`, window icon (`electron/main.js`) |

A macOS icon without the full plate is shrunk by macOS 26 and placed on a grey plate, so the macOS master keeps
the Apple grid exactly. Windows and Linux have no such grid; with the macOS margins the icon would look smaller
than its neighbours.

| File | Purpose |
|---|---|
| `electron/assets/logo.png` | Transparent quill (1024×1024, 700 high) — the source of both masters; the app itself does not load it |
| `build/icons/icon.icns` | macOS, 16–1024 px (generated) |
| `build/icons/icon.ico` | Windows, 16–256 px (generated) |
| `build/icons/linux/NxN.png` | Linux, 16, 24, 32, 48, 64, 128, 256 and 512 px (generated) |

`build.linux.icon` points at the `build/icons/linux/` directory, and electron-builder installs each `NxN.png`
into `usr/share/icons/hicolor/NxN/apps/` of the AppImage. Given a single PNG, it copies the file as is: the
1024 px master would land in `hicolor/1024x1024`, a size the hicolor theme does not define, and desktops that
look the icon up through the theme (GTK, so GNOME) would show none.

The quill is set half-way between the centre of its box and the centre of its ink, as its mass sits up and
right; on the plates it is 598 px high (macOS) and 651 px (Windows, Linux).

The macOS menu bar has an icon of its own: a template image, black with the shape in alpha only, which macOS
tints for a light or dark menu bar. Windows and Linux have no template images, so their tray icons are the same
quill in fixed colours.

| File | Purpose |
|---|---|
| `build/icons/trayTemplate.svg` | Source of every tray icon: the quill, 16 pt in an 18 pt frame |
| `electron/assets/trayTemplate.png` | Menu bar icon, 18×18 (generated) |
| `electron/assets/trayTemplate@2x.png` | Menu bar icon for Retina, 36×36 (generated) |
| `electron/assets/trayOnDark.ico` | Windows, dark taskbar: white, frames of 16, 20, 24, 32, 40 and 48 px (generated) |
| `electron/assets/trayOnLight.ico` | Windows, light taskbar: black, the same frames (generated) |
| `electron/assets/trayLinux.png` | Linux: white with a dark outline, 44×44; Electron hands the panel one file and the panel scales it (generated) |

Electron marks an image as a template by the `Template` at the end of its name and loads the `@2x` file next
to it, so the names stay as they are. After changing the SVG, render both PNG files from it (`rsvg-convert`
from librsvg):
```bash
rsvg-convert -w 18 -h 18 build/icons/trayTemplate.svg -o electron/assets/trayTemplate.png
rsvg-convert -w 36 -h 36 build/icons/trayTemplate.svg -o electron/assets/trayTemplate@2x.png
```
Then build the Windows and Linux tray icons from it (needs `rsvg-convert` and ImageMagick's `magick`):
```bash
node scripts/build-tray-icons.js
```

The masters are drawn in the design file (page "Logo") and exported at 1×. After replacing a master, rebuild
the installer icons and commit them:
```bash
node scripts/build-icons.js
```
The script uses the `png2icons` npm package. `tests/build/app-icons.test.js` checks the plate geometry of both
masters, that `icon.icns`, `icon.ico` and the Linux size set were built from them, that both menu bar icons are template
images of the right size, and the sizes and colours of the Windows and Linux tray icons.

---

## Code signing

Releases carry no certificate: they are not notarized for macOS and not signed for Windows.

### macOS: ad hoc signature

`build.mac.identity` is `"-"`, so electron-builder signs the whole `Sonorus.app` **ad hoc**: every executable and library in it (the capture helper and the bundled Python included) with the hardened runtime and `build/entitlements.mac.plist`, and the bundle with its `Info.plist` and resources sealed. No certificate is looked up in the keychain, so a local build is signed the same way as the CI one, whatever certificates the machine holds.

Without it electron-builder leaves only the signature the linker puts on every arm64 binary (`flags=0x20002(adhoc,linker-signed)`, `Info.plist=not bound`, `Sealed Resources=none`). macOS refuses such an app notifications, and Microphone and System Audio Recording permissions need a signed bundle to be tied to.

`build-mac` runs `node scripts/check-mac-signature.js dist` after electron-builder. It mounts the `.dmg` and fails if `codesign --verify --deep --strict` fails for `Sonorus.app`, if the app's `Info.plist` is not bound or its resources are not sealed, if the app, `sonorus-capture` or the bundled Python is signed only by the linker or without the hardened runtime, if an entitlement of `build/entitlements.mac.plist` is missing from one of them, or if `Info.plist` lacks a usage description of `build.mac.extendInfo`. It needs macOS (`codesign`, `hdiutil`); to check a local build: `npm run build:mac && node scripts/check-mac-signature.js dist` with only the new `.dmg` in `dist/`.

What an ad hoc signature does not give:

- **Gatekeeper.** A `.dmg` downloaded from GitHub is still blocked on first launch: the signature names no developer and is not notarized ([Install on macOS](../build-and-install/macos.md#install)).
- **Permissions across updates.** Each build has its own signature, so after installing a new version macOS asks for Microphone and System Audio Recording again.

### Windows and Linux

- **Windows**: SmartScreen warning → "More info" → "Run anyway"
- **Linux**: no signing required

A Developer ID certificate and notarization (Apple Developer account, $99/yr) would remove the Gatekeeper prompt and keep permissions across updates; an EV certificate ($300+/yr) would give Windows SmartScreen trust.
