# Video Gen

[Download for Windows and macOS](https://videogen.fun/) · [Report a bug](https://github.com/lifelessrealm/videogen-source/issues/new) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

Desktop source for **Video Gen 3.3.9**, a local-first creative studio. Bring your existing clips into the timeline, animate captions, generate images, video, music, narration and 3D assets, or ask Studio Assistant to plan an edit. Choose the models and storage location in Settings. Local editing works independently of paid API accounts.

## What’s new in 3.3.9

* **Music Studio** includes a section editor, vocal directions, singer references, five ACE-Step choices, take comparison, passage replacement and extension. Try the four-part stem mixer with independent level and pan, three-band EQ, compression, reverb and lossless exports.
* **Music Video Director** plans timed shots from a track or a song prompt. Lock takes, review costs and hardware estimates, resume a draft and finish in the timeline. Lip sync uses an optional manual provider handoff.
* **Studio kit** keeps templates, brand presets, characters, authorized singer profiles, karaoke and B-roll selection together.
* **Projects** can export a version with its linked media, including prompts and reference recordings, then import a new copy. Install custom fonts and models separately. Share carefully and use trusted archives.
* **Studio status** shows hardware usage and provides a persistent offline setting for the app's update, model setup and cloud requests.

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
