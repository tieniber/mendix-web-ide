namespace MxReview.StudioPro;

/// <summary>
/// Where the mxreview command is: MXREVIEW_PATH, then the PATH, then the usual install folders. A
/// macOS app started from the Dock does not get the shell's PATH, so those folders are tried too.
/// </summary>
public static class MxReviewLocator
{
    public static string? Find()
    {
        var set = Environment.GetEnvironmentVariable("MXREVIEW_PATH");
        if (!string.IsNullOrWhiteSpace(set) && File.Exists(set)) return set;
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
}
