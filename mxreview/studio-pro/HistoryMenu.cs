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
        yield return new MenuViewModel("Show history (MxReview)", () => Actions.ShowHistory(new Studio(server, docking, messages, log, () => CurrentApp), document.Id.ToString(), document.Name, Actions.Theme(Configuration)));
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
                Actions.ShowHistory(Sp, unit.Id.ToString(), (unit as IDocument)?.Name ?? "document", theme);
            else if (!string.IsNullOrEmpty(activeName))
                Actions.ShowHistory(Sp, activeName, activeName, theme);
            else messages.ShowInformation("Open a document first: its history opens in a new tab.");
        });
        yield return new MenuViewModel("Review uncommitted changes", () => Actions.ReviewUncommitted(Sp, Actions.Theme(Configuration)));
        yield return new MenuViewModel("Compare commits", () => Actions.CompareCommits(Sp, Actions.Theme(Configuration)));
    }

    Studio Sp => new(server, docking, messages, log, () => CurrentApp);
}

static class Actions
{
    public static string? AppDir(Mendix.StudioPro.ExtensionsAPI.Model.IModel? app) => (app?.Root as IProject)?.DirectoryPath;

    /// <summary>Studio Pro's light or dark mode, for MxReview's pages.</summary>
    public static string Theme(IConfiguration configuration) => configuration.Theme == ThemeSupport.Dark ? "dark" : "light";

    public static void ShowHistory(Studio sp, string doc, string name, string theme) =>
        Open(sp, $"History: {name}", $"MxReview could not show the history of {name}", dir => sp.Server.OpenHistoryAsync(dir, doc, theme));

    public static void ReviewUncommitted(Studio sp, string theme) =>
        Open(sp, "Uncommitted changes", "MxReview could not review the uncommitted changes", dir => sp.Server.OpenUncommittedReviewAsync(dir, theme));

    public static void CompareCommits(Studio sp, string theme) =>
        Open(sp, "Compare commits", "MxReview could not open", dir => sp.Server.OpenPickerAsync(dir, theme));

    // the page's address comes at once (the server reads in the background, the page showing how far)
    static async void Open(Studio sp, string title, string failed, Func<string, Task<string>> ask)
    {
        var dir = AppDir(sp.App());
        if (dir == null) return;
        sp.Listen(); // on Studio Pro's own thread: what the pages ask for is done there too
        try { sp.Docking.OpenTab(new MxReviewTab(title, await ask(dir))); }
        catch (Exception e) { sp.Report(failed, e); }
    }
}

/// <summary>What the extension works with in Studio Pro, and what MxReview's pages ask of it: a tab of
/// its own for a document, a history or a review, and a document's editor (MxReviewServer.Requested).</summary>
sealed class Studio(MxReviewServer server, IDockingWindowService docking, IMessageBoxService messages, ILogService log, Func<Mendix.StudioPro.ExtensionsAPI.Model.IModel?> app)
{
    public MxReviewServer Server => server;
    public IDockingWindowService Docking => docking;
    public Func<Mendix.StudioPro.ExtensionsAPI.Model.IModel?> App => app;

    // the latest one listens: the requests come from one server, whichever menu started it
    static Studio? listening;
    static SynchronizationContext? ui;

    public void Listen()
    {
        ui = SynchronizationContext.Current ?? ui;
        if (listening == null) server.Requested += m => { var sp = listening; if (sp == null) return; if (ui != null) ui.Post(_ => sp.Handle(m), null); else sp.Handle(m); };
        listening = this;
    }

    void Handle(System.Text.Json.JsonElement m)
    {
        try
        {
            if (m.TryGetProperty("open", out var open))
                docking.OpenTab(new MxReviewTab(open.GetProperty("title").GetString() ?? "MxReview", open.GetProperty("url").GetString()!));
            else if (m.TryGetProperty("edit", out var edit))
            {
                var name = edit.TryGetProperty("name", out var n) ? n.GetString() : "the document";
                var model = app();
                if (model != null && model.TryGetAbstractUnitById(edit.GetProperty("id").GetString()!, out var unit) && unit != null && docking.TryOpenEditor(unit, null)) return;
                messages.ShowInformation($"Studio Pro cannot open {name}: it may have been deleted or renamed since, or be a document Studio Pro does not open from an extension.");
            }
        }
        catch (Exception e) { Report("MxReview could not open it", e); }
    }

    public void Report(string what, Exception e)
    {
        log.Error(what, e);
        var detail = server.LastErrors();
        messages.ShowError($"{what}: {e.Message}", string.IsNullOrEmpty(detail) ? null : detail);
    }
}
