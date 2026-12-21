using System.ComponentModel.Composition;
using System.Diagnostics;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;

namespace MxReview.StudioPro;

/// <summary>
/// The mxreview command (MxReviewLocator: the script the extension carries, on Studio Pro's Node), run
/// as "mxreview serve" for the app open in Studio Pro: started on first use, kept while the app is open, asked for a review or a document's history, whose address it answers.
/// It stops when its input closes: when Studio Pro unloads the extension, or ends.
/// </summary>
[Export(typeof(MxReviewServer))]
[PartCreationPolicy(CreationPolicy.Shared)]
public sealed class MxReviewServer : IDisposable
{
    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMinutes(5) };
    readonly SemaphoreSlim gate = new(1, 1);
    readonly StringBuilder errors = new();
    Process? process;
    string? baseUrl, appDir;

    /// <summary>What a page asks Studio Pro to open, as mxreview serve writes it after its first line:
    /// { "open": { "title", "url" } } or { "edit": { "id", "name" } }. Raised on a background thread.</summary>
    public event Action<JsonElement>? Requested;

    /// <summary>The address of a document's history (doc: its unit id or qualified name), answered at
    /// once: its page shows how far the reading has come, and any error. theme ("light" or "dark"): the
    /// page's, instead of the computer's setting.</summary>
    public async Task<string> OpenHistoryAsync(string app, string doc, string? theme = null) => Themed(await AskAsync(app, "open/history", new Dictionary<string, object?> { ["doc"] = doc, ["background"] = true }).ConfigureAwait(false), theme);

    /// <summary>The address of a review of the changes not committed yet, answered at once: its page
    /// shows how far the reading has come, and any error.</summary>
    public async Task<string> OpenUncommittedReviewAsync(string app, string? theme = null) => Themed(await AskAsync(app, "open/review", new Dictionary<string, object?> { ["base"] = "HEAD", ["background"] = true }).ConfigureAwait(false), theme);

    /// <summary>The address of the page that picks two versions of the app to compare.</summary>
    public async Task<string> OpenPickerAsync(string app, string? theme = null) => Themed(await AskAsync(app, "open/picker", []).ConfigureAwait(false), theme);

    static string Themed(string url, string? theme) => theme == null ? url : $"{url}?theme={theme}";

    async Task<string> AskAsync(string app, string what, Dictionary<string, object?> body)
    {
        var url = await EnsureStartedAsync(app).ConfigureAwait(false);
        using var response = await Http.PostAsJsonAsync(url + what, body).ConfigureAwait(false);
        var answer = await response.Content.ReadFromJsonAsync<JsonElement>().ConfigureAwait(false);
        if (answer.TryGetProperty("error", out var error)) throw new MxReviewException(error.GetString() ?? "MxReview could not open it");
        return answer.GetProperty("url").GetString() ?? throw new MxReviewException("MxReview gave no address");
    }

    async Task<string> EnsureStartedAsync(string app)
    {
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (process is { HasExited: false } && baseUrl != null && appDir == app) return baseUrl;
            Stop();
            var command = MxReviewLocator.Find() ?? throw new MxReviewNotFoundException();
            var start = new ProcessStartInfo
            {
                FileName = command.FileName,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                UseShellExecute = false, CreateNoWindow = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8,
            };
            foreach (var a in command.Args.Concat(["serve", "-C", app])) start.ArgumentList.Add(a);
            lock (errors) errors.Clear();
            var p = Process.Start(start) ?? throw new MxReviewException($"{command} did not start");
            p.ErrorDataReceived += (_, e) => { if (e.Data == null) return; lock (errors) { errors.AppendLine(e.Data); if (errors.Length > 8000) errors.Remove(0, errors.Length - 8000); } };
            p.BeginErrorReadLine();
            // its first line: { "mxreview": version, "url": address }
            var line = await p.StandardOutput.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60)).ConfigureAwait(false);
            if (string.IsNullOrWhiteSpace(line))
            {
                p.WaitForExit(2000);
                throw new MxReviewException("MxReview stopped: " + LastErrors());
            }
            var hello = JsonDocument.Parse(line).RootElement;
            process = p;
            appDir = app;
            _ = Task.Run(() => ReadRequestsAsync(p));
            baseUrl = hello.GetProperty("url").GetString();
            return baseUrl ?? throw new MxReviewException("MxReview gave no address");
        }
        catch (TimeoutException) { Stop(); throw new MxReviewException("MxReview did not answer within a minute: " + LastErrors()); }
        finally { gate.Release(); }
    }

    // every line after the first, until mxreview ends
    async Task ReadRequestsAsync(Process p)
    {
        try
        {
            while (await p.StandardOutput.ReadLineAsync().ConfigureAwait(false) is { } line)
            {
                if (string.IsNullOrWhiteSpace(line)) continue;
                try { Requested?.Invoke(JsonDocument.Parse(line).RootElement.Clone()); }
                catch (JsonException) { /* not a request */ }
            }
        }
        catch (Exception) { /* mxreview ended */ }
    }

    /// <summary>What mxreview last wrote on its error output, for a message.</summary>
    public string LastErrors() { lock (errors) return errors.ToString().Trim(); }

    void Stop()
    {
        var p = process;
        process = null; baseUrl = null; appDir = null;
        if (p == null) return;
        try
        {
            if (!p.HasExited)
            {
                p.StandardInput.Close(); // mxreview serve stops when its input closes
                if (!p.WaitForExit(3000)) p.Kill(entireProcessTree: true);
            }
        }
        catch (Exception) { /* already gone */ }
        finally { p.Dispose(); }
    }

    public void Dispose() => Stop();
}

public class MxReviewException(string message) : Exception(message);

public sealed class MxReviewNotFoundException() : MxReviewException(
    "MxReview cannot start: the extension runs its mxreview folder on the Node.js that comes with Studio Pro " +
    "(Studio Pro 10.24 or later), and found one of them missing. Unzip the extension again, whole, or set the " +
    "MXREVIEW_PATH environment variable to an mxreview executable, then restart Studio Pro.");
