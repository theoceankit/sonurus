---
sidebar_position: 99
---

# Third-party components

Parts made by others that Sonorus ships inside the app, with their authors and licences. Settings
links here, under the version (Third-party components).

## Speaker diarization model

Sonorus ships the pyannote speaker diarization pipeline **speaker-diarization-community-1**: it tells
the speakers of a recording apart, and its speaker embedding model recognizes their voices across
recordings. It comes with the app, so no Hugging Face account, token or download is needed.

| | |
|---|---|
| Source | [huggingface.co/pyannote/speaker-diarization-community-1](https://huggingface.co/pyannote/speaker-diarization-community-1) |
| Revision | `3533c8cf8e369892e6b79ff1bf80f7b0286a54ee` (2025-09-29) |
| Licence | [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/) |
| Changes | None. Only the files the pipeline loads are included: `config.yaml`, `segmentation/`, `embedding/` and `plda/` with their READMEs. |

Authors:

- **Pipeline and segmentation model**: pyannote, by Hervé Bredin and Alexis Plaquet
  ([pyannote-audio](https://github.com/pyannote/pyannote-audio)).
- **Speaker embedding model** (`embedding/`): WeSpeaker ResNet34-LM trained on VoxCeleb, by Hongji Wang,
  Chengdong Liang, Shuai Wang, Zhengyang Chen, Binbin Zhang, Xu Xiang, Yanlei Deng and Yanmin Qian:
  "Wespeaker: A research and production oriented speaker embedding learning toolkit", ICASSP 2023
  ([wespeaker](https://github.com/wenet-e2e/wespeaker)). Copied by pyannote from
  [pyannote/wespeaker-voxceleb-resnet34-LM](https://huggingface.co/pyannote/wespeaker-voxceleb-resnet34-LM).
- **PLDA model for VBx clustering** (`plda/`): [BUT Speech@FIT](https://speech.fit.vut.cz/), integrated
  into pyannote.audio by Jiangyu Han and Petr Pálka.

The licensor offers the model as-is and as-available, without warranties of any kind; see section 5
of the licence. The full licence text and a notice with the same attribution lie next to the model's
files: `models/speaker-diarization-community-1/LICENSE` and `NOTICE` in the repository, and in the
`backend/models/speaker-diarization-community-1/` folder of the app's resources once installed.

How the model is packaged and checked: [Packaging](distribution/packaging.md); every model the app
uses: [Dependencies](environment/dependencies.md).
