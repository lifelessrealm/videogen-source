"""Native window owner and token-checked desktop commands."""
import ctypes
import os
import sys
import time
import threading
import traceback
from pathlib import Path


def initialize_media(*, offline=False):
    # Use the user's existing tools when present, otherwise the app-local pair.
    import shutil
    if not (shutil.which('ffmpeg') and shutil.which('ffprobe')):
        try:
            import ffmpeg_binaries as tools
            # Import discovers cached tools. init() also downloads a missing pair.
            if not offline:
                tools.init()
            if not (tools.FFMPEG_PATH and tools.FFPROBE_PATH):
                return
            os.environ['PATH'] = str(Path(tools.FFMPEG_PATH).parent) + os.pathsep + os.environ.get('PATH', '')
        except ImportError:
            pass


def _working(app):
    with app.lock:
        return app.models.busy or app.current or (getattr(app, 'portable_lock', None) and app.portable_lock.locked()) or (not app.paused and any(
            j['status'] in ('queued','rendering','stopping') for j in app.jobs))


def focus(app):
    window = app.window
    if window is None:
        return False
    app.hidden.clear()
    if app.minimized:
        window.restore()
    window.show()
    return True


EDGES = ('w', 'e', 'n', 'nw', 'ne', 's', 'sw', 'se')


def _resize_bounds(start, edge, dx, dy, minimum):
    """Physical coordinates. Keep the opposite corner fixed even past the minimum."""
    x, y, w, h = start
    dx = min(w - minimum[0], dx) if 'w' in edge else max(minimum[0] - w, dx)
    dy = min(h - minimum[1], dy) if 'n' in edge else max(minimum[1] - h, dy)
    if 'w' in edge:
        x, w = x + dx, w - dx
    elif 'e' in edge:
        w += dx
    if 'n' in edge:
        y, h = y + dy, h - dy
    elif 's' in edge:
        h += dy
    return x, y, w, h


class _WindowsFrame:
    """WinForms owns resize, work-area maximize and full-monitor mode."""
    def __init__(self, form):
        from System.Windows.Forms import Timer
        self.form = form
        self.full = False
        self.previous_max = False
        self.drag = None
        self.timer = Timer()
        self.timer.Interval = 15
        self.timer.Tick += self.tick
        form.FormClosed += self.dispose
        form.Resize += self.rounded
        self.rounded()

    def dispose(self, *_):
        self.timer.Stop()
        self.timer.Dispose()

    def rounded(self, *_):
        from System.Drawing import Region
        from System.Drawing.Drawing2D import GraphicsPath
        from System.Windows.Forms import FormWindowState
        form = self.form
        old = form.Region
        if form.WindowState == FormWindowState.Normal and not self.full:
            w, h = form.Width, form.Height
            d = min(w, h, max(24, round(32 * form.DeviceDpi / 96)))
            curve = GraphicsPath()
            for x, y, a in [(0, 0, 180), (w-d, 0, 270), (w-d, h-d, 0), (0, h-d, 90)]:
                curve.AddArc(x, y, d, d, a, 90)
            curve.CloseFigure()
            form.Region = Region(curve)
            curve.Dispose()
        else:
            form.Region = None
        if old:
            old.Dispose()

    @staticmethod
    def pointer():
        from System.Windows.Forms import Control, MouseButtons
        point = Control.MousePosition
        return point.X, point.Y, Control.MouseButtons.HasFlag(MouseButtons.Left)

    def tick(self, *_):
        from System.Windows.Forms import FormWindowState
        form = self.form
        x, y, down = self.pointer()
        if not down or form.WindowState != FormWindowState.Normal or not form.Visible:
            self.timer.Stop()
            form.Capture = False
            self.drag = None
            return
        edge, start, ox, oy = self.drag
        bounds = _resize_bounds(start, edge, x-ox, y-oy,
                                (form.MinimumSize.Width, form.MinimumSize.Height))
        if bounds != (form.Left, form.Top, form.Width, form.Height):
            form.SetBounds(*bounds)

    def apply(self, action):
        from System.Drawing import Rectangle
        from System.Windows.Forms import FormWindowState, Screen
        form = self.form
        normal, maximum = FormWindowState.Normal, FormWindowState.Maximized
        if action in EDGES and form.WindowState == normal and not self.full:
            # A borderless WebView2 form has no sizing frame for SC_SIZE. Capture
            # at the OS level so moving off the page does not drop the drag.
            x, y, down = self.pointer()
            if down:
                self.drag = action, (form.Left, form.Top, form.Width, form.Height), x, y
                form.Capture = True
                self.timer.Start()
        elif action in ('toggle', 'fullscreen'):
            screen = Screen.FromControl(form)
            maximize = form.WindowState != maximum
            if self.full:
                self.full = False
                maximize = self.previous_max if action == 'fullscreen' else False
            elif action == 'fullscreen':
                self.previous_max = form.WindowState == maximum
                self.full = maximize = True
            form.WindowState = normal
            # Win32's maximized position is relative to the current monitor.
            area = screen.Bounds if self.full else screen.WorkingArea
            form.MaximizedBounds = Rectangle(area.X - screen.Bounds.X, area.Y - screen.Bounds.Y,
                                              area.Width, area.Height)
            if maximize:
                form.WindowState = maximum
        return 'fullscreen' if self.full else 'maximized' if form.WindowState == maximum else 'window'


def _mac_frame(window, action):
    import AppKit
    from PyObjCTools import AppHelper
    done = threading.Event()
    mode = ['window']

    def apply():
        try:
            native = window.native
            if action == 'setup':
                # Keep native AppKit edge/corner resizing around the custom toolbar.
                native.setStyleMask_(native.styleMask() | AppKit.NSWindowStyleMaskResizable)
                native.setCollectionBehavior_(native.collectionBehavior() |
                                              AppKit.NSWindowCollectionBehaviorFullScreenPrimary)
            full = bool(native.styleMask() & AppKit.NSWindowStyleMaskFullScreen)
            if action == 'fullscreen' or (action == 'toggle' and full):
                native.toggleFullScreen_(None)
                full = not full
            elif action == 'toggle':
                native.zoom_(None)
            mode[0] = 'fullscreen' if full else 'maximized' if native.isZoomed() else 'window'
        finally:
            done.set()

    AppHelper.callAfter(apply)
    done.wait(2)
    return mode[0]


def show(app, url, token):
    import webview
    webview.settings['ALLOW_DOWNLOADS'] = True
    webview.settings['DRAG_REGION_DIRECT_TARGET_ONLY'] = True

    class Bridge:
        def cloud(self, key, payload):
            if key != token:
                return {'error':'Permission denied.'}
            import cloud
            return app.network.call('cloud',payload,cloud.handle)

        def assistant(self, key, payload):
            if key != token or app.updater.restarting:
                return {'error':'Unavailable.'}
            return app.network.call('assistant',payload,lambda data:app.assistant.handle(data,native=True))

        def connectors(self, key, payload):
            if key != token or app.updater.restarting:
                return {'error':'Unavailable.'}
            import connectors
            return app.network.call('connectors',payload,connectors.handle)

        def updates(self, key, payload):
            if key != token:
                return {'error':'Permission denied.'}
            return app.network.call('updates',payload,app.updater.handle)

        def controls(self, key, action):
            if key != token:
                return False
            if action == 'minimize':
                window.minimize()
            elif action in ('toggle', 'fullscreen', 'mode') or action in EDGES:
                if sys.platform == 'darwin':
                    return _mac_frame(window, action)
                if os.name == 'nt':
                    from System import Action
                    result = []
                    def command():
                        if not frame:
                            frame.append(_WindowsFrame(window.native))
                        result.append(frame[0].apply(action))
                    window.native.Invoke(Action(command))
                    return result[0]
            elif action == 'close':
                if _working(app):
                    window.hide()
                    app.hidden.set()
                else:
                    window.destroy()
            elif action == 'desktop':
                return sys.platform
            return True

        def folder(self, key):
            if key != token:
                return ''
            result = window.create_file_dialog(webview.FileDialog.FOLDER, allow_multiple=False)
            return str(result[0]) if result else ''

    frame = []
    sw,sh = 1550,1060
    if os.name=='nt':
        user=ctypes.windll.user32
        sw,sh=user.GetSystemMetrics(0),user.GetSystemMetrics(1)
    elif sys.platform == 'darwin':
        import AppKit
        screen = AppKit.NSScreen.mainScreen()
        if screen is not None:
            size = screen.visibleFrame().size
            sw, sh = int(size.width), int(size.height) + 50
    window = webview.create_window('Video Gen',url,js_api=Bridge(),width=min(sw-36,1460),
              height=min(sh-86,956),min_size=(680,520),frameless=True,easy_drag=False,
              text_select=True,shadow=True,background_color='#17171F',resizable=True)
    app.window=window
    def style():
        if sys.platform == 'darwin':
            _mac_frame(window, 'setup')
            return
        if os.name!='nt':
            return
        try:
            from System import Action
            from System.Drawing import Icon
            from System.Windows.Forms import Screen
            from webview.platforms.winforms import DwmSetWindowAttribute
            form=window.native
            def configure():
                form.Icon=Icon(str(Path(__file__).with_name('VideoGen.ico')))
                area = Screen.FromControl(form).WorkingArea
                if form.Width > area.Width or form.Height > area.Height:
                    width, height = min(form.Width, area.Width-24), min(form.Height, area.Height-24)
                    form.SetBounds(area.Left + (area.Width-width)//2, area.Top + (area.Height-height)//2,
                                   width, height)
                DwmSetWindowAttribute(form.Handle.ToInt32(),33,2)
                if not frame:
                    frame.append(_WindowsFrame(form))
            form.Invoke(Action(configure))
        except Exception:
            traceback.print_exc()
    def restored():
        app.minimized=False
    def minimized():
        app.minimized=True
    def finish():
        # The shortcut can show the same workspace again during a long render.
        while not app.stop.wait(.5) and app.window is window:
            if app.hidden.is_set() and not _working(app) and app.hidden.is_set():
                window.destroy()
                break
    window.events.minimized += minimized
    window.events.shown += style
    window.events.maximized += restored
    window.events.restored += restored
    cache=app.cache/'Desktop'
    cache.mkdir(exist_ok=True)
    threading.Thread(target=finish,daemon=True).start()
    webview.start(gui='edgechromium' if os.name=='nt' else 'cocoa',
                  private_mode=False,storage_path=str(cache))
    app.window=None


def run(app, http, token, browse):
    """Desktop first. Finish queued work on window close, keeping the server responsive."""
    url='http://'+http.host+'/'
    def serve():
        while not app.stop.is_set():
            http.handle_request()
    thread=threading.Thread(target=serve,daemon=True)
    thread.start()
    native='--desktop' in sys.argv
    if native:
        try:
            show(app,url,token)
        except Exception:
            traceback.print_exc()
            app.window=None
            native=False
    if not native:
        browse(url)
    while not app.stop.wait(.5):
        if not _working(app) and (native or time.monotonic()-(app.last_seen or app.started)>180):
            break
    app.stop.set()
    thread.join(1)

