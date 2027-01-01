"""Queue local transcription of the actual edited audio. Keep SRT in the library."""
import tempfile
from pathlib import Path

import creative
import editor
import pipeline


def settings(app, payload):
    options = payload['autoCaption']
    if not isinstance(options, dict):
        raise ValueError('Select caption settings.')
    s, _ = editor.settings(app, dict(payload, captions=[]))
    choose = editor._choice
    config = dict(
        source=choose(options, 'source', 'dialogue', editor.AUDIO_SOURCES),
        transcriber=choose(options, 'transcriber', 'whisper_tiny', ('whisper_tiny', 'whisper_base')),
        language=choose(options, 'language', 'auto', ('auto', 'en', 'zh', 'de', 'es', 'fr', 'it', 'ja',
                                                    'ko', 'pt', 'ru', 'ar', 'hi', 'nl')),
        translation=choose(options, 'translation', 'original', ('original', 'english')),
        words=choose(options, 'words', 0, (0, 1, 3, 6, 10)))
    if type(config['words']) is not int:
        raise ValueError('Choose a valid caption length.')
    if not app.available.get(config['transcriber']):
        raise ValueError('Install your chosen Whisper model in Model settings first.')
    if s['muted'] or not s['masterVolume']:
        raise ValueError('Unmute the master output and raise its volume before transcribing.')
    s['autoCaption'] = config
    s['prompt'] = ('Captions · ' + s['prompt'])[:100]
    return s, '.srt'


def generate(app, settings, target, progress, cancel):
    config = settings['autoCaption']
    with tempfile.TemporaryDirectory(dir=app.cache) as directory:
        wav = Path(directory) / 'mix.wav'
        pipeline.checked(cancel)
        editor.mix_audio(app, settings, wav, pipeline.subprogress(progress, 0, 20), cancel, config['source'])
        pipeline.checked(cancel)
        creative._transcribe(app, wav, config, target, pipeline.subprogress(progress, 20, 79), cancel)
        progress(100, 'Subtitles ready')
