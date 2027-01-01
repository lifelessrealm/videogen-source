# Video Gen

[Download for Windows and macOS](https://videogen.fun/) · [Report a bug](https://github.com/lifelessrealm/videogen-source/issues/new) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

Desktop source for **Video Gen 3.3.16**, a local-first creative studio. Bring your existing clips into the timeline, animate captions, generate images, video, music, narration and 3D assets, or ask Studio Assistant to plan an edit. Choose the models and storage location in Settings. Local editing works independently of paid API accounts.

## What’s new in 3.3.16

* **Shot Studio** puts the prompt, start frame, camera and output settings next to the preview. Use the six shortcuts or open the camera menu for additional moves. Select a shortcut again to return to **As written**.
* **Motion preview** lets you scrub a framing guide on a still without running a model. The generated motion depends on the model. Open **Fine-tune** for lens, seed and sampler controls, or reuse a recent take’s settings.

## Recent updates

* **Timeline Studio** places the preview beside your clip controls with separate text, video and audio tracks below. Drag the filmstrip handles to trim a shot, step a frame at a time or jump between cuts.
* **Overview** lets you navigate the entire project without changing zoom. The caption switch below the preview leaves your exported subtitles unchanged.

* **Director Studio** puts the song, preview and scene strip in one workspace. Plan from a prompt, preview a scene against its lyric cue, choose a camera move or rearrange shots without shifting the lyrics. Send the cut to Timeline with editable subtitles.
* **Quick montage** keeps the existing workflow for cutting your clips to a beat. You can switch back without losing your clip order.

* **Vocal Studio** puts the lead vocal beside a singer sample. Select a saved singer, switch backing music on or off, and compare your original with the conversion at the same point. Export MP3, WAV or FLAC.
* **Separate vocals** opens the Audio tool to isolate a lead or instrumental. Send the finished stem straight back to Voice.

* **Swap Studio** puts the original, up to 12 references and optional group matching alongside the preview. Compare finished renders with a draggable divider, zoom in, scrub clips and send results to the timeline.
* **Apple silicon setup** detects a translated launch and prepares native tools when an older Intel runtime is still installed. For this repair, quit Video Gen and replace Video Gen.app with the full Mac download. Keep your Application Support folder. The in-app updater updates the studio code only.
* **Songwriter** puts sound controls beside a full lyrics editor. Paste words, reorder sections, link choruses and undo changes. Choose Text to edit the whole song.
* **Playback** stays in a compact bottom bar. Seek on the waveform, compare takes at the same point, adjust volume or send a take to the timeline.
* **Music Video Director and karaoke captions** can use the selected song’s lyrics, including repeated choruses. Voice permissions stay separate.

## Build a local copy

Use a clean clone and Python 3.12 or newer. Run the following in the repository root. The preparation step draws four abstract thumbnails in place of promotional artwork.

```sh
python -m pip install pillow
python tools/verify-source.py --prepare
```

On 64-bit Windows with .NET Framework 4.8, open PowerShell and build the installer.

```powershell
.\site\desktop\build-win.ps1 -OutputFile .\Video-Gen-Setup.exe
```

For macOS 14 or newer, package the application with Python.

```sh
python3 site/desktop/build-mac.py Video-Gen-macOS.zip Video-Gen-macOS.tar.gz
```

Local builds are unsigned. The installer and first launch require internet access to fetch the runtime. Model weights are optional downloads with separate terms and hardware requirements. Availability depends on platform, memory and GPU support. The public verification key in the source is used to verify official release manifests. Change the update channel and trust key if maintaining your own fork.

## Explore and test

* [Desktop server](site/studio/server.py) handles the loopback API and job queue.
* [Interface](site/studio/web) contains the workspace and timeline.
* [Model manager](site/studio/model_manager.py) lists local runtimes and model packs.
* [Installer sources](site/desktop) contain the launchers and platform build scripts.
* [Tests](tests) use temporary projects. Some optional integration tests require FFmpeg, a browser or installed models.

```sh
python -m pip install pillow numpy scipy certifi cryptography
python -m unittest discover -s tests -p test_server.py
```

## License and release process

Video Gen desktop source is available under the [GNU General Public License, version 3 only](LICENSE) (GPL-3.0-only). Bundled typefaces retain their [original notices and licenses](site/studio/font-licenses.txt). Third-party models, runtimes and external services have separate terms. The license includes no warranty.

This repository publishes reviewed desktop source snapshots. Propose changes through a pull request. The required **Desktop / verified source** status is posted by a maintainer after local validation of the exact pull request commit. The optional GitHub Actions workflow is manual. Official releases go through a separate production build. Production credentials, signing services, site infrastructure, model weights, demo footage and private projects are excluded.
