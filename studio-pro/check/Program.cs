// dotnet run --project studio-pro/check -- <app folder> <document> : what the extension does on
// "Show history" and "Review uncommitted changes", without Studio Pro. Exits 1 on any failure.
// Without Studio Pro there is no Studio Pro Node: MXREVIEW_NODE names the node to run mxreview on.
using MxReview.StudioPro;

var (app, doc) = (args[0], args[1]);
Console.WriteLine($"mxreview: {MxReviewLocator.Find()?.ToString() ?? "(not found)"}");
using var server = new MxReviewServer();
var history = await server.OpenHistoryAsync(app, doc);
Console.WriteLine($"history: {history}");
var page = await new HttpClient().GetStringAsync(history);
if (!page.Contains("Loading the history")) throw new Exception("not the history page");
var again = await server.OpenHistoryAsync(app, doc);
if (new Uri(again).Port != new Uri(history).Port) throw new Exception("a second mxreview was started");
var review = await server.OpenUncommittedReviewAsync(app, "dark");
if (!review.EndsWith("/?theme=dark") || !(await new HttpClient().GetStringAsync(review)).Contains("mxr-theme")) throw new Exception("the theme is not passed on");
Console.WriteLine($"review: {review}");
// a history opens at once: its page shows how far the reading has come, then any error
var missing = await server.OpenHistoryAsync(app, "Nope.Nothing");
for (var i = 0; ; i++)
{
    var p = System.Text.Json.JsonDocument.Parse(await new HttpClient().GetStringAsync(missing + "api/progress")).RootElement;
    if (p.TryGetProperty("error", out var err) && err.GetString()!.Contains("no document")) { Console.WriteLine($"missing: {err.GetString()}"); break; }
    if (p.TryGetProperty("ready", out _) || i > 600) throw new Exception("no error for a missing document");
    await Task.Delay(200);
}
server.Dispose();
try { await new HttpClient().GetStringAsync(history); throw new Exception("mxreview still running"); }
catch (HttpRequestException) { Console.WriteLine("stopped: ok"); }
