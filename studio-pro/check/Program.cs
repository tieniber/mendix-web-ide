// dotnet run --project studio-pro/check -- <app folder> <document> : what the extension does on
// "Show history" and "Review uncommitted changes", without Studio Pro. Exits 1 on any failure.
using MxReview.StudioPro;

var (app, doc) = (args[0], args[1]);
Console.WriteLine($"mxreview: {MxReviewLocator.Find() ?? "(not found)"}");
using var server = new MxReviewServer();
var history = await server.OpenHistoryAsync(app, doc);
Console.WriteLine($"history: {history}");
var page = await new HttpClient().GetStringAsync(history);
if (!page.Contains("Loading the history")) throw new Exception("not the history page");
var again = await server.OpenHistoryAsync(app, doc);
if (new Uri(again).Port != new Uri(history).Port) throw new Exception("a second mxreview was started");
var review = await server.OpenUncommittedReviewAsync(app);
Console.WriteLine($"review: {review}");
try { await server.OpenHistoryAsync(app, "Nope.Nothing"); throw new Exception("no error for a missing document"); }
catch (MxReviewException e) when (e.Message.Contains("no document")) { Console.WriteLine($"missing: {e.Message}"); }
server.Dispose();
try { await new HttpClient().GetStringAsync(history); throw new Exception("mxreview still running"); }
catch (HttpRequestException) { Console.WriteLine("stopped: ok"); }
