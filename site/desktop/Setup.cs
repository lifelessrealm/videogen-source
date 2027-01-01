// Video Gen per-user setup. Compile with desktop/build-win.ps1 using .NET Framework.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal static class Setup
{
    const string RetryFile = ".video-gen-setup";
    const string RetryValue = "Video Gen desktop setup v1";
    static readonly StringComparison Ci = StringComparison.OrdinalIgnoreCase;

    [STAThread]
    public static int Main(string[] args)
    {
        // This mode never starts PowerShell, installs anything, or opens a window.
        if (args.Length != 0)
        {
            if (args.Length != 2 || args[0] != "--extract-test") return 2;
            try
            {
                Extract(Target(args[1], true), new List<string>());
                return 0;
            }
            catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (SetupWindow form = new SetupWindow()) Application.Run(form);
        return 0;
    }

    static bool Inside(string target, string parent)
    {
        return !String.IsNullOrEmpty(parent) &&
               (target.Equals(parent, Ci) || target.StartsWith(parent + "\\", Ci));
    }

    static void RejectLink(string path)
    {
        if ((Directory.Exists(path) || File.Exists(path)) &&
            (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("Choose a direct local folder, without junctions or symbolic links.");
    }

    static string Target(string raw, bool emptyOnly)
    {
        raw = raw.Trim().Replace('/', '\\');
        if (!Regex.IsMatch(raw, @"^[A-Za-z]:\\") || raw.IndexOfAny(new char[] {'"', '[', ']'}) >= 0)
            throw new IOException("Choose an absolute local folder such as D:\\Video Gen.");
        foreach (string part in raw.Substring(3).Split('\\'))
        {
            if (part.EndsWith(".") || part.EndsWith(" ") || part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new IOException("Choose a folder with a valid Windows name.");
        }
        string target = Path.GetFullPath(raw).TrimEnd('\\');
        if (target.Length < 4 || File.Exists(target))
            throw new IOException("Choose a dedicated folder below the root of a local drive.");
        DriveInfo drive = new DriveInfo(Path.GetPathRoot(target));
        if (!drive.IsReady || (drive.DriveType != DriveType.Fixed && drive.DriveType != DriveType.Removable))
            throw new IOException("Choose a local drive that is connected and ready.");
        foreach (string blocked in new string[] {
            Environment.GetFolderPath(Environment.SpecialFolder.Windows),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            drive.RootDirectory.FullName + "System Volume Information",
            drive.RootDirectory.FullName + "$Recycle.Bin" })
        {
            if (Inside(target, blocked)) throw new IOException("Please choose a folder outside Windows system directories.");
        }
        for (DirectoryInfo d = new DirectoryInfo(target); d != null; d = d.Parent) RejectLink(d.FullName);
        if (Directory.Exists(target) && Directory.GetFileSystemEntries(target).Length != 0)
        {
            if (emptyOnly) throw new IOException("The extraction target must be empty.");
            foreach (string name in new string[] {"studio", "Cache", "Tools", ".studio-env", RetryFile})
                RejectLink(Path.Combine(target, name));
            string retry = Path.Combine(target, RetryFile);
            bool existing = File.Exists(Path.Combine(target, "studio", "VideoGen.ico")) &&
                            File.Exists(Path.Combine(target, "studio", "server.py"));
            bool partial = File.Exists(retry) && new FileInfo(retry).Length < 100 &&
                           File.ReadAllText(retry) == RetryValue;
            if (!existing && !partial)
                throw new IOException("This folder contains other files. Select an empty folder or an existing Video Gen installation.");
        }
        return target;
    }

    // Locate the exact payload using the unsigned PE boundary. Authenticode adds
    // its certificate table after our 8-byte-aligned footer. The digest catches
    // corruption. Publisher authentication, if configured, comes from Windows.
    static Stream Bundle()
    {
        const int footer = 56;
        const int maximum = 32 * 1024 * 1024;
        using (FileStream file = File.Open(Assembly.GetExecutingAssembly().Location,
                                          FileMode.Open, FileAccess.Read, FileShare.Read))
        using (BinaryReader reader = new BinaryReader(file))
        {
            file.Position = 0x3c;
            long pe = reader.ReadUInt32();
            file.Position = pe;
            if (reader.ReadUInt32() != 0x4550) throw new InvalidDataException("Invalid Windows package.");
            long header = pe + 24;
            file.Position = header;
            if (reader.ReadUInt16() != 0x20b) throw new InvalidDataException("Expected a 64-bit Windows package.");
            // The PE32+ certificate directory uses an absolute file offset.
            file.Position = header + 112 + 4 * 8;
            long cert = reader.ReadUInt32(), size = reader.ReadUInt32();
            if ((cert == 0) != (size == 0) || (cert != 0 && (cert % 8 != 0 || cert + size != file.Length)))
                throw new InvalidDataException("Invalid certificate table.");
            long end = (cert == 0 ? file.Length : cert) - footer;
            if (end < header + 152) throw new InvalidDataException("Incomplete setup file.");
            file.Position = end;
            if (Encoding.ASCII.GetString(reader.ReadBytes(8)) != "VGPKG001")
                throw new InvalidDataException("Missing setup package. Download the complete installer.");
            long offset = reader.ReadInt64(), length = reader.ReadInt64();
            if (length <= 0 || length > maximum || offset != end - length || offset < header + 152)
                throw new InvalidDataException("Invalid setup payload length.");
            byte[] expected = reader.ReadBytes(32);
            file.Position = offset;
            byte[] data = reader.ReadBytes((int)length);
            if (expected.Length != 32 || data.Length != length)
                throw new InvalidDataException("Truncated setup file.");
            using (SHA256 hash = SHA256.Create())
            {
                byte[] actual = hash.ComputeHash(data);
                for (int i = 0; i < expected.Length; ++i)
                    if (expected[i] != actual[i]) throw new InvalidDataException("Setup checksum mismatch.");
            }
            return new MemoryStream(data, false);
        }
    }

    static void Extract(string folder, List<string> written)
    {
        Directory.CreateDirectory(folder);
        if (Directory.GetFileSystemEntries(folder).Length != 0) throw new IOException("The setup folder must be empty.");
        using (Stream bundle = Bundle())
        using (ZipArchive zip = new ZipArchive(bundle, ZipArchiveMode.Read))
        {
            long remaining = 32 * 1024 * 1024;
            if (zip.Entries.Count > 512) throw new InvalidDataException("Too many installation files.");
            foreach (ZipArchiveEntry e in zip.Entries)
            {
                if (e.Length > remaining) throw new InvalidDataException("Installation files are too large.");
                remaining -= e.Length;
                if (!Regex.IsMatch(e.FullName, @"\A(desktop/(base\.txt|bootstrap\.ps1)|studio/(web/)?[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+)\z"))
                    throw new InvalidDataException("Unexpected entry in the installation package.");
                string output = Path.GetFullPath(Path.Combine(folder, e.FullName));
                if (!output.StartsWith(folder + "\\", Ci)) throw new InvalidDataException("Invalid setup path.");
                string parent = Path.GetDirectoryName(output);
                Directory.CreateDirectory(parent);
                RejectLink(parent);
                using (FileStream dest = new FileStream(output, FileMode.CreateNew, FileAccess.Write))
                using (Stream src = e.Open())
                {
                    written.Add(output);
                    byte[] block = new byte[32768];
                    int count;
                    while ((count = src.Read(block, 0, block.Length)) > 0)
                    {
                        if (dest.Length + count > e.Length) throw new InvalidDataException("Invalid setup file length.");
                        dest.Write(block, 0, count);
                    }
                    if (dest.Length != e.Length) throw new IOException("Setup could not extract " + e.Name);
                }
            }
        }
        if (!File.Exists(Path.Combine(folder, "desktop", "bootstrap.ps1")) ||
            !File.Exists(Path.Combine(folder, "studio", "server.py")))
            throw new InvalidDataException("Incomplete setup package.");
    }

    internal static void Install(string path, Action<string> log)
    {
        string target = Target(path, false);
        string work = Path.Combine(Path.GetTempPath(), "VideoGen-" + Guid.NewGuid().ToString("N"));
        List<string> files = new List<string>();
        try
        {
            log("Preparing your installation…");
            Extract(work, files);
            Directory.CreateDirectory(target);
            string retry = Path.Combine(target, RetryFile);
            if (Directory.GetFileSystemEntries(target).Length == 0) File.WriteAllText(retry, RetryValue);
            string script = Path.Combine(work, "desktop", "bootstrap.ps1");
            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
            info.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"" +
                             script + "\" -Destination \"" + target + "\"";
            info.WorkingDirectory = work;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardError = true;
            info.RedirectStandardOutput = true;
            using (Process child = new Process())
            {
                child.StartInfo = info;
                DataReceivedEventHandler report = delegate(object sender, DataReceivedEventArgs line)
                {
                    if (!String.IsNullOrWhiteSpace(line.Data)) log(line.Data);
                };
                child.OutputDataReceived += report;
                child.ErrorDataReceived += report;
                child.Start();
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
                child.WaitForExit();
                if (child.ExitCode != 0) throw new IOException("Setup did not finish. Review the messages above and retry.");
            }
            if (File.Exists(retry) && new FileInfo(retry).Length < 100 && File.ReadAllText(retry) == RetryValue)
                File.Delete(retry);
        }
        finally
        {
            // Only remove files this process created under its own private staging path.
            foreach (string file in files)
            {
                try { File.Delete(file); } catch (IOException) {} catch (UnauthorizedAccessException) {}
            }
            foreach (string name in new string[] { "studio\\web", "studio", "desktop", "" })
            {
                try { Directory.Delete(Path.Combine(work, name), false); }
                catch (IOException) {} catch (UnauthorizedAccessException) {}
            }
        }
    }
}

internal sealed class SetupWindow : Form
{
    readonly Color accent = Color.FromArgb(255, 155, 102);
    readonly Color dim = Color.FromArgb(190, 191, 207);
    readonly TextBox location = new TextBox(), output = new TextBox();
    readonly Button browse = new Button(), install = new Button();
    readonly ProgressBar progress = new ProgressBar();
    readonly Label status = new Label();
    bool running, installed;

    public SetupWindow()
    {
        Text = "Video Gen setup";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(27, 28, 37);
        ForeColor = Color.White;
        Font = new Font("Segoe UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(628, 502);
        PictureBox symbol = new PictureBox {Image = Icon.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom};
        Put(symbol, 28, 25, 45, 45);
        Label title = new Label {Text = "Video Gen", Font = new Font("Segoe UI", 22, FontStyle.Bold)};
        Put(title, 82, 24, 480, 47);
        Label intro = new Label {ForeColor = dim, Text =
            "Setup downloads a private runtime and creates a desktop shortcut. Choose your AI models and their storage folder in the app after installation."};
        Put(intro, 30, 85, 568, 53);
        Put(new Label { Text="Installation folder", Font = new Font("Segoe UI", 10, FontStyle.Bold) }, 30, 146, 530, 25);
        location.Text = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Video Gen");
        location.BackColor = Color.FromArgb(42, 43, 56); location.ForeColor = Color.White;
        location.BorderStyle = BorderStyle.FixedSingle;
        Put(location, 30, 180, 447, 32);
        Style(browse, "Browse…", false);
        Put(browse, 490, 175, 108, 34);
        browse.Click += Browse;
        status.Text = "Close Video Gen before updating an existing install.";
        status.ForeColor = dim;
        Put(status, 30, 229, 568, 29);
        progress.Style = ProgressBarStyle.Continuous;
        Put(progress, 30, 260, 568, 6);
        output.Multiline = true; output.ReadOnly = true; output.ScrollBars = ScrollBars.Vertical;
        output.BackColor = Color.FromArgb(19, 20, 28); output.ForeColor = dim;
        output.BorderStyle = BorderStyle.None;
        output.Font = new Font("Consolas", 9);
        output.Text = "Internet access is required during setup. Models are optional.";
        Put(output, 30, 284, 568, 121);
        Style(install, "Install Video Gen", true);
        Put(install, 397, 429, 201, 46);
        install.Click += StartInstall;
        AcceptButton = install;
        FormClosing += delegate(object sender, FormClosingEventArgs e)
        {
            if (running && e.CloseReason == CloseReason.UserClosing)
            {
                status.Text = "Wait for setup to finish before closing.";
                e.Cancel = true;
            }
        };
    }

    void Put(Control item, int x, int y, int width, int height)
    {
        item.SetBounds(x, y, width, height); Controls.Add(item);
    }

    void Style(Button button, string title, bool main)
    {
        button.Text = title; button.FlatStyle = FlatStyle.Flat; button.FlatAppearance.BorderSize = 0;
        button.Font = new Font("Segoe UI", 10, FontStyle.Bold);
        button.BackColor = main ? accent : Color.FromArgb(61, 62, 77);
        button.ForeColor = main ? Color.FromArgb(36, 17, 9) : Color.White;
        button.Cursor = Cursors.Hand;
    }

    void Browse(object sender, EventArgs e)
    {
        using (FolderBrowserDialog chooser = new FolderBrowserDialog())
        {
            chooser.Description = "Choose an empty folder or your existing Video Gen installation.";
            chooser.SelectedPath = location.Text;
            if (chooser.ShowDialog(this) == DialogResult.OK) location.Text = chooser.SelectedPath;
        }
    }

    void Log(string line)
    {
        if (IsDisposed || !IsHandleCreated) return;
        BeginInvoke(new Action(delegate {
            output.AppendText(line + Environment.NewLine);
            output.SelectionStart=output.Text.Length;
            output.ScrollToCaret();
        }));
    }

    void StartInstall(object sender, EventArgs e)
    {
        if (installed) { Close(); return; }
        if (running) return;
        string target = location.Text;
        running = true;
        location.Enabled = browse.Enabled = install.Enabled = false;
        output.Clear();
        status.Text = "Installing Video Gen…"; status.ForeColor = accent;
        progress.Style = ProgressBarStyle.Marquee;
        install.Text = "Installing…";
        ThreadPool.QueueUserWorkItem(delegate {
            string error = null;
            try { Setup.Install(target, Log); }
            catch (Exception ex) { error = ex.Message; Log(error); }
            BeginInvoke(new Action(delegate {
                running = false;
                installed = error == null;
                install.Enabled = true;
                browse.Enabled = location.Enabled = !installed;
                progress.Style = ProgressBarStyle.Continuous;
                progress.Value = installed ? 100 : 0;
                install.Text = installed ? "Done" : "Try again";
                status.ForeColor = installed ? Color.FromArgb(127, 222, 180) : accent;
                status.Text = installed ? "Ready. Use Models to choose additional tools." : "Setup needs attention.";
            }));
        });
    }
}
