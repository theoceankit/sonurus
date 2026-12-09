---
sidebar_position: 98
---

# Known Issues

All open issues in one place.

---

### A Google calendar shows a new event hours late

**Severity:** a meeting added or moved shortly before it starts may be missing from the calendar's events.

**Symptom:** Settings → Integrations says the calendar was updated a few minutes ago, but an event created or changed in Google Calendar within the last hours is not among its events.

**Cause:** Google refreshes the secret address of a calendar (Settings and sharing → Secret address in iCal format) on its own schedule, often hours after a change; Sonorus fetches it every 15 minutes, but gets what Google serves. Outlook's published calendars may lag as well. Some company accounts (Microsoft 365, Google Workspace) forbid publishing a calendar or leave the attendees out of the feed.

**Workaround:** export the calendar as an `.ics` file and add it with Add .ics file, or choose the file again for an existing one (Replace file in its menu).

---

### Recording does not start on macOS older than 26 (0.3.0–0.3.3)

**Severity:** no live recording at all, neither system audio nor microphone. Fixed in 0.3.4.

**Symptom:** starting a recording shows `Could not start recording: sonorus-capture failed to start: dyld[…]: Library not loaded: /usr/lib/swift/libswift_DarwinFoundation2.dylib … (built for macOS 26.0 which is newer than running OS)`.

**Cause:** the capture helper of these releases was built without a deployment target on a macOS 26 build machine, so it requires macOS 26, although the app supports macOS 14.2 and newer.

**Workaround:** update to 0.3.4. Or, with Xcode Command Line Tools and a checkout of the repository at the installed version, rebuild the helper for macOS 14.2 and sign it and the app again:

```bash
swiftc -O -target arm64-apple-macos14.2 native/macos/sonorus-capture/main.swift \
  -framework AVFoundation -framework CoreAudio -framework Foundation -o /tmp/sonorus-capture
H=/Applications/Sonorus.app/Contents/Resources/mac/sonorus-capture
cp /tmp/sonorus-capture "$H"
codesign --force --sign - --options runtime --entitlements build/entitlements.mac.plist "$H"
codesign --force --sign - --options runtime --entitlements build/entitlements.mac.plist /Applications/Sonorus.app
```

The app's signature changes, so macOS may ask again for the Microphone and System Audio Recording permissions. An update of the app replaces the patched helper.

---

### Recordings in a language without an alignment model are not transcribed

**Severity:** the recording stays in the queue as failed; nothing is lost.

**Symptom:** a job fails a few seconds after it starts with `Language "xx" has no alignment model and cannot be transcribed`. The queue shows `No alignment model for "<language>"`.

**Cause:** Whisper recognizes about 100 languages, but word timings and speakers need an alignment model, and the catalog has one for 40 of them. Without word timings a transcript would be split only at Whisper's chunks of up to 30 s, each with a single speaker, so such a language is refused. Most often the language was detected wrongly: Russian speech is sometimes detected as Bulgarian, Belarusian, Macedonian or Serbian.

**Workaround:** if the detection was wrong, open the job's Transcription settings, choose the recording's language and retry. A recording really in a language outside the catalog cannot be transcribed.

---

### Old WhisperX alignment models left on disk

**Severity:** disk space only.

**Symptom:** after an update from 0.3.x, `.models/alignment/` (or `~/.cache/torch/hub/checkpoints/`) may hold a file `wav2vec2_fairseq_base_ls960_asr_ls960.pth` or `wav2vec2_voxpopuli_base_10k_asr_<language>.pt` of about 360 MB each.

**Cause:** earlier versions let WhisperX download its own model for English, French, German, Spanish or Italian during the first job in that language. These languages now use catalog models downloaded in Settings → Languages, and the old files are no longer read.

**Workaround:** delete those files by hand.

---

### torchcodec warning on macOS

**Severity:** cosmetic — does not affect functionality.

**Symptom:** at server startup, pyannote prints a multi-line warning about `torchcodec` failing to load `libavutil.*.dylib`:

```
UserWarning: torchcodec is not installed correctly so built-in audio decoding will fail.
  Reason: no LC_RPATH's found
```

**Cause:** `torchcodec` (a torchaudio dependency) expects FFmpeg shared libraries at a hardcoded rpath. Homebrew installs FFmpeg at `/opt/homebrew/lib/`, which `torchcodec` does not search.

**Impact:** none. The pipeline loads audio via WhisperX (which calls the `ffmpeg` binary directly) and passes pre-loaded waveform tensors to PyAnnote. `torchcodec`'s own audio decoder is never invoked.

**Suppression:** the warning is hidden when `VERBOSE=false` (default) via `suppress_ml_noise("startup")` in `app/warnings.py`, called from `app/api/main.py` at import time.

**Workaround (optional):** set `DYLD_LIBRARY_PATH=/opt/homebrew/lib` before starting the server. This lets `torchcodec` find the FFmpeg dylibs and eliminates the warning at the source.

---

### GPU acceleration on Windows not yet checked on real hardware

**Severity:** unknown — the Windows path is covered by tests and a VM without a GPU only.

**Symptom:** none known. On Linux the download, the self-check and transcription on an NVIDIA GPU were checked on real hardware; on Windows only the section without a GPU (no NVIDIA GPU found) was.

**Cause:** the Windows CUDA build ships the CUDA libraries inside the `torch` wheel; CTranslate2 (faster-whisper) relies on finding them once PyTorch has loaded them.

**Workaround:** if the self-check fails, Settings → GPU acceleration shows "GPU check failed" with the reason and the app keeps transcribing on the CPU; **Remove** frees the space. macOS is CPU-only (no CUDA). See [GPU acceleration](./ui/electron/gpu-acceleration.md).


---

### A lost recording device is not always noticed

**Severity:** low — the recording goes on, sometimes with silence.

**Symptom:** a microphone unplugged mid-recording on Windows, or one whose capture process exits, stops the recording, saves it and says so. An output device lost on Windows goes on as silence until Stop. On Linux PipeWire may move a recording to another device without a word, or keep the stream open with no audio.

**Cause:** only a capture process that ends by itself tells the backend that a source is gone; the sound server may keep the process running.

**Workaround:** check the device before a long recording; a recording that went silent is still saved up to Stop.

---

### Microphone access asked for the terminal in development on macOS

**Severity:** low — development only.

**Symptom:** with `npm start` from a terminal, macOS asks microphone access for the terminal, not for Sonorus, on the first microphone recording.

**Cause:** the system asks for the app that started the backend, which started the capture helper.

**Workaround:** allow it for the terminal in System Settings → Privacy & Security → Microphone; the packaged app is asked for itself.

---

### AppImage taskbar icon shows generic icon on GNOME

**Severity:** cosmetic — does not affect functionality.

**Symptom:** when Sonorus is running as an AppImage, the GNOME taskbar shows a generic application icon instead of the Sonorus icon.

**Cause:** AppImages are not installed to the system and have no `.desktop` file registered with GNOME. Without a registered desktop entry, GNOME cannot map the running window to the correct icon.

**Fix:** install [AppImageLauncher](https://github.com/TheAssassin/AppImageLauncher), which automatically integrates AppImages into the system:
```bash
yay -S appimagelauncher   # Arch/CachyOS
```
After integration, the Sonorus icon appears correctly in the taskbar, app switcher, and dock.

**Note:** this issue does not affect `.deb`/`.rpm` packages or future distribution through system package managers. macOS and Windows builds are unaffected.

---

### Gatekeeper / SmartScreen warnings

**Severity:** minor UX friction — does not affect functionality.

**Symptom:**
- **macOS:** "Sonorus cannot be opened because it is from an unidentified developer."
- **Windows:** "Windows protected your PC" / SmartScreen warning.

**Cause:** releases carry no developer certificate: the macOS app is signed only ad hoc and not notarized, the Windows installer is unsigned. macOS Gatekeeper and Windows SmartScreen flag apps from unknown publishers.

**Workaround:**
- macOS: System Settings → Privacy & Security → **Open Anyway** (older macOS: right-click the `.app` → Open → Open), once per installed version. A `.dmg` built locally is not blocked.
- Windows: click "More info" → "Run anyway".

**Note:** removing the warnings requires signed and notarized builds, which are not set up yet.
