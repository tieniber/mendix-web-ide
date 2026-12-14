using System.ComponentModel.Composition;
using Mendix.StudioPro.ExtensionsAPI;
using Mendix.StudioPro.ExtensionsAPI.Model.Projects;
using Mendix.StudioPro.ExtensionsAPI.Services;
using Mendix.StudioPro.ExtensionsAPI.UI.Events;
using Mendix.StudioPro.ExtensionsAPI.UI.Menu;
using Mendix.StudioPro.ExtensionsAPI.UI.Services;

namespace MxReview.StudioPro;

/// <summary>"Show history" on a document in the App Explorer. Studio Pro offers it only on the documents
/// its extensions API knows: not on JavaScript actions, whose history the Extensions menu opens.</summary>
[Export(typeof(ContextMenuExtension<>))]
[method: ImportingConstructor]
public sealed class HistoryMenu(MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log)
    : ContextMenuExtension<IDocument>
{
    public override IEnumerable<MenuViewModel> GetContextMenus(IDocument document)
    {
        yield return new MenuViewModel("Show history (MxReview)", () => Actions.ShowHistory(Actions.AppDir(CurrentApp), server, docking, messages, log, document.Id.ToString(), document.Name, Actions.Theme(Configuration)));
    }
}

/// <summary>Extensions › MxReview: the history of the open document, a review of the uncommitted
/// changes, and two versions of the app to compare.</summary>
[Export(typeof(MenuExtension))]
public sealed class MxReviewMenu : MenuExtension
{
    readonly MxReviewServer server;
    readonly IDockingWindowService docking;
    readonly IMessageBoxService messages;
    readonly ILogService log;
    // the open document's name, as Studio Pro tells it even for a document its API does not know (a
    // JavaScript action): its history is then looked up by that name
    string? activeName;

    [ImportingConstructor]
    public MxReviewMenu(MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log)
    {
        (this.server, this.docking, this.messages, this.log) = (server, docking, messages, log);
        Subscribe<ExtensionUnloading>(server.Dispose);
        Subscribe<ActiveDocumentChanged>(e => activeName = e.DocumentName);
    }

    public override IEnumerable<MenuViewModel> GetMenus()
    {
        yield return new MenuViewModel("History of the open document", () =>
        {
            if (CurrentApp == null) return;
            var theme = Actions.Theme(Configuration);
            if (docking.TryGetActiveEditor(CurrentApp, out var unit) && unit != null)
                Actions.ShowHistory(Actions.AppDir(CurrentApp), server, docking, messages, log, unit.Id.ToString(), (unit as IDocument)?.Name ?? "document", theme);
            else if (!string.IsNullOrEmpty(activeName))
                Actions.ShowHistory(Actions.AppDir(CurrentApp), server, docking, messages, log, activeName, activeName, theme);
            else messages.ShowInformation("Open a document first: its history opens in a new tab.");
        });
        yield return new MenuViewModel("Review uncommitted changes", () => Actions.ReviewUncommitted(Actions.AppDir(CurrentApp), server, docking, messages, log, Actions.Theme(Configuration)));
        yield return new MenuViewModel("Compare commits", () => Actions.CompareCommits(Actions.AppDir(CurrentApp), server, docking, messages, log, Actions.Theme(Configuration)));
    }
}

static class Actions
{
    public static string? AppDir(Mendix.StudioPro.ExtensionsAPI.Model.IModel? app) => (app?.Root as IProject)?.DirectoryPath;

    /// <summary>Studio Pro's light or dark mode, for MxReview's pages.</summary>
    public static string Theme(IConfiguration configuration) => configuration.Theme == ThemeSupport.Dark ? "dark" : "light";

    public static void ShowHistory(string? dir, MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log, string doc, string name, string theme) =>
        Open(dir, server, docking, messages, log, $"History: {name}", $"MxReview could not show the history of {name}", () => server.OpenHistoryAsync(dir!, doc, theme));

    public static void ReviewUncommitted(string? dir, MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log, string theme) =>
        Open(dir, server, docking, messages, log, "Uncommitted changes", "MxReview could not review the uncommitted changes", () => server.OpenUncommittedReviewAsync(dir!, theme));

    public static void CompareCommits(string? dir, MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log, string theme) =>
        Open(dir, server, docking, messages, log, "Compare commits", "MxReview could not open", () => server.OpenPickerAsync(dir!, theme));

    // the page's address comes at once (the server reads in the background, the page showing how far)
    static async void Open(string? dir, MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log, string title, string failed, Func<Task<string>> ask)
    {
        if (dir == null) return;
        try { docking.OpenTab(new MxReviewTab(title, await ask())); }
        catch (Exception e) { Report(messages, log, server, failed, e); }
    }

    static void Report(IMessageBoxService messages, ILogService log, MxReviewServer server, string what, Exception e)
    {
        log.Error(what, e);
        var detail = server.LastErrors();
        messages.ShowError($"{what}: {e.Message}", string.IsNullOrEmpty(detail) ? null : detail);
    }
}
