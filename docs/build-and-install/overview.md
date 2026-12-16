---
slug: /category/build-and-install
---

# Build and install

Building Sonorus from source and installing, running and removing the app, one page per operating system:

- [Linux](linux.md)
- [macOS](macos.md)
- [Windows](windows.md)

## Supported platforms

| Platform | System | Installer | GPU acceleration |
|---|---|---|---|
| Linux | x86_64 with glibc 2.28 or later | AppImage | NVIDIA, downloaded in Settings |
| macOS | Apple Silicon, macOS 14.2 or later | DMG | No: CPU only, CUDA is not available on macOS |
| Windows | Windows 10 or 11, x64 | Setup EXE | NVIDIA, downloaded in Settings |

The installed app takes about 3 GB on disk, and a Whisper model from 39 MB (Tiny) to 1.55 GB (Large v3) more. Without a GPU every platform transcribes on the CPU, more slowly. GPU acceleration needs an NVIDIA card with compute capability 7.0 or newer and driver 570 or newer ([GPU acceleration](../environment/setup.md#gpu-acceleration)).
