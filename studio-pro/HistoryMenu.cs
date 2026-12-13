using System.ComponentModel.Composition;
using Mendix.StudioPro.ExtensionsAPI.Model.Projects;
using Mendix.StudioPro.ExtensionsAPI.Services;
using Mendix.StudioPro.ExtensionsAPI.UI.Events;
using Mendix.StudioPro.ExtensionsAPI.UI.Menu;
using Mendix.StudioPro.ExtensionsAPI.UI.Services;

namespace MxReview.StudioPro;

/// <summary>"Show history" on a document in the App Explorer.</summary>
[Export(typeof(ContextMenuExtension<>))]
[method: ImportingConstructor]
public sealed class HistoryMenu(MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log)
    : ContextMenuExtension<IDocument>
{
    public override IEnumerable<MenuViewModel> GetContextMenus(IDocument document)
    {
        yield return new MenuViewModel("Show history (MxReview)", () => Actions.ShowHistory(Actions.AppDir(CurrentApp), server, docking, messages, log, document.Id.ToString(), document.Name));
    }
}

/// <summary>Extensions › MxReview: the history of the open document, and a review of the uncommitted changes.</summary>
[Export(typeof(MenuExtension))]
[method: ImportingConstructor]
public sealed class MxReviewMenu(MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log)
    : MenuExtension
{
    bool subscribed;

    public override IEnumerable<MenuViewModel> GetMenus()
    {
        if (!subscribed) { subscribed = true; Subscribe<ExtensionUnloading>(server.Dispose); }
        yield return new MenuViewModel("History of the open document", () =>
        {
            if (CurrentApp == null) return;
            if (!docking.TryGetActiveEditor(CurrentApp, out var unit) || unit == null) { messages.ShowInformation("Open a document first: its history opens in a new tab."); return; }
            Actions.ShowHistory(Actions.AppDir(CurrentApp), server, docking, messages, log, unit.Id.ToString(), (unit as IDocument)?.Name ?? "document");
        });
        yield return new MenuViewModel("Review uncommitted changes", () => Actions.ReviewUncommitted(Actions.AppDir(CurrentApp), server, docking, messages, log));
    }
}

static class Actions
{
    public static string? AppDir(Mendix.StudioPro.ExtensionsAPI.Model.IModel? app) => (app?.Root as IProject)?.DirectoryPath;

    public static async void ShowHistory(string? dir, MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log, string unitId, string name)
    {
        if (dir == null) return;
        try
        {
            var url = await server.OpenHistoryAsync(dir, unitId);
            docking.OpenTab(new MxReviewTab($"History: {name}", url));
        }
        catch (Exception e) { Report(messages, log, server, $"MxReview could not show the history of {name}", e); }
    }

    public static async void ReviewUncommitted(string? dir, MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log)
    {
        if (dir == null) return;
        try
        {
            var url = await server.OpenUncommittedReviewAsync(dir);
            docking.OpenTab(new MxReviewTab("Uncommitted changes", url));
        }
        catch (Exception e) { Report(messages, log, server, "MxReview could not review the uncommitted changes", e); }
    }

    static void Report(IMessageBoxService messages, ILogService log, MxReviewServer server, string what, Exception e)
    {
        log.Error(what, e);
        var detail = server.LastErrors();
        messages.ShowError($"{what}: {e.Message}", string.IsNullOrEmpty(detail) ? null : detail);
    }
}
