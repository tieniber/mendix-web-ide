using Mendix.StudioPro.ExtensionsAPI.UI.Tab;
using Mendix.StudioPro.ExtensionsAPI.UI.WebView;

namespace MxReview.StudioPro;

/// <summary>A Studio Pro tab showing one page of the local MxReview server.</summary>
public sealed class MxReviewTab : WebViewTabViewModel
{
    readonly Uri address;
    public MxReviewTab(string title, string url) { Title = title; address = new Uri(url); }
    public override void InitWebView(IWebView webView) => webView.Address = address;
}
