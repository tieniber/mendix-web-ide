using System.Runtime.InteropServices;

namespace MxReview.StudioPro;

/// <summary>How to start mxreview: a program, and the arguments that come before mxreview's own.</summary>
public sealed record MxReviewCommand(string FileName, IReadOnlyList<string> Args)
{
    public override string ToString() => string.Join(" ", Args.Prepend(FileName));
}

/// <summary>
/// Where mxreview is. First MXREVIEW_PATH, an mxreview to use instead. Then the script the extension
/// carries (mxreview/mxreview.cjs, beside the DLL), run on the Node.js that comes with Studio Pro
/// (&lt;install&gt;/modeler/tools/node/&lt;platform&gt;/node, 22.17 in Studio Pro 10.24); MXREVIEW_NODE names
/// another node. Last an mxreview installed on its own: on the PATH, or in the usual install folders.
/// A macOS app started from the Dock does not get the shell's PATH, so those folders are tried too.
/// </summary>
public static class MxReviewLocator
{
    public static MxReviewCommand? Find()
    {
        var set = Environment.GetEnvironmentVariable("MXREVIEW_PATH");
        if (!string.IsNullOrWhiteSpace(set) && File.Exists(set)) return Executable(set);
        var script = BundledScript();
        var node = script == null ? null : FindNode();
        if (script != null && node != null) return new(node, [script]);
        var installed = FindInstalled();
        return installed == null ? null : Executable(installed);
    }

    /// <summary>The script that comes with the extension, if it is there.</summary>
    public static string? BundledScript()
    {
        var dll = typeof(MxReviewLocator).Assembly.Location;
        if (string.IsNullOrEmpty(dll)) return null;
        var f = Path.Combine(Path.GetDirectoryName(dll)!, "mxreview", "mxreview.cjs");
        return File.Exists(f) ? f : null;
    }

    /// <summary>Studio Pro's node: in tools/node/&lt;platform&gt; of its modeler folder, which is (or is
    /// above, on macOS) the folder Studio Pro runs from.</summary>
    public static string? FindNode()
    {
        var set = Environment.GetEnvironmentVariable("MXREVIEW_NODE");
        if (!string.IsNullOrWhiteSpace(set) && File.Exists(set)) return set;
        var exe = OperatingSystem.IsWindows() ? "node.exe" : "node";
        var os = OperatingSystem.IsWindows() ? "win" : OperatingSystem.IsMacOS() ? "osx" : "linux";
        var arch = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? "arm64" : "x64";
        var starts = new[] { AppContext.BaseDirectory, Path.GetDirectoryName(Environment.ProcessPath ?? "") };
        foreach (var start in starts)
            for (var dir = string.IsNullOrEmpty(start) ? null : new DirectoryInfo(start); dir != null; dir = dir.Parent)
                foreach (var tools in new[] { Path.Combine(dir.FullName, "tools", "node"), Path.Combine(dir.FullName, "modeler", "tools", "node") })
                {
                    if (!Directory.Exists(tools)) continue;
                    var own = Path.Combine(tools, $"{os}-{arch}", exe);
                    if (File.Exists(own)) return own;
                    // another architecture of the same system (x64 under emulation)
                    var any = Directory.GetDirectories(tools, os + "-*").Select(d => Path.Combine(d, exe)).FirstOrDefault(File.Exists);
                    if (any != null) return any;
                }
        return null;
    }

    static string? FindInstalled()
    {
        var names = OperatingSystem.IsWindows() ? new[] { "mxreview.exe", "mxreview.cmd" } : new[] { "mxreview" };
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var dirs = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries).ToList();
        if (OperatingSystem.IsWindows())
        {
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            dirs.AddRange([Path.Combine(local, "Programs", "mxreview"), Path.Combine(local, "mxreview"), Path.Combine(home, "mxreview")]);
        }
        else dirs.AddRange(["/opt/homebrew/bin", "/usr/local/bin", Path.Combine(home, ".local", "bin"), Path.Combine(home, "bin"), Path.Combine(home, "mxreview")]);
        foreach (var dir in dirs)
            foreach (var name in names)
            {
                var f = Path.Combine(dir.Trim('"'), name);
                if (File.Exists(f)) return f;
            }
        return null;
    }

    // npm's mxreview on Windows is a .cmd: run by cmd.exe
    static MxReviewCommand Executable(string f) =>
        OperatingSystem.IsWindows() && f.EndsWith(".cmd", StringComparison.OrdinalIgnoreCase) ? new("cmd.exe", ["/c", f]) : new(f, []);
}
