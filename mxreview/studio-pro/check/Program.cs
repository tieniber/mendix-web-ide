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
// the uncommitted changes open at once too: their page shows how far the reading has come
var review = await server.OpenUncommittedReviewAsync(app, "dark");
if (!review.EndsWith("/?theme=dark") || !(await new HttpClient().GetStringAsync(review)).Contains("mxr-theme")) throw new Exception("the theme is not passed on");
var reviewAt = review[..review.IndexOf('?')];
for (var i = 0; ; i++)
{
    var p = System.Text.Json.JsonDocument.Parse(await new HttpClient().GetStringAsync(reviewAt + "api/progress")).RootElement;
    if (p.TryGetProperty("ready", out _)) break;
    if (p.TryGetProperty("error", out var err) || i > 600) throw new Exception($"the review was not read: {p}");
    await Task.Delay(200);
}
Console.WriteLine($"review: {review}");
// a page asks Studio Pro for a tab of its own: the request reaches the extension (MxReviewServer.Requested)
var requested = new TaskCompletionSource<System.Text.Json.JsonElement>();
server.Requested += m => requested.TrySetResult(m);
var root = review[..(review.IndexOf("/r/") + 1)];
var reviewId = review[(review.IndexOf("/r/") + 3)..review.IndexOf('/', review.IndexOf("/r/") + 3)];
using (var asked = await new HttpClient().PostAsync(root + "host", new StringContent($$"""{"open":"doc","review":"{{reviewId}}","path":"x.mxunit","title":"X"}""")))
    if (!asked.IsSuccessStatusCode) throw new Exception($"the page could not ask: {await asked.Content.ReadAsStringAsync()}");
var request = await requested.Task.WaitAsync(TimeSpan.FromSeconds(10));
if (request.GetProperty("open").GetProperty("title").GetString() != "X" || !request.GetProperty("open").GetProperty("url").GetString()!.EndsWith("#doc=x.mxunit")) throw new Exception($"not the request: {request}");
Console.WriteLine($"requested: {request}");
// Compare commits: the picker, on this app
var picker = await server.OpenPickerAsync(app, "dark");
if (!(await new HttpClient().GetStringAsync(picker)).Contains("pick two versions")) throw new Exception("not the picker");
Console.WriteLine($"picker: {picker}");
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
