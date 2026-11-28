using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MineBuildStudio;

/// <summary>
/// Calls tools on the AIBuild mod's MCP server (JSON-RPC over HTTP). The mod's server is stateless and
/// answers plain JSON, but a streamed (SSE) answer and a session id are handled too.
/// </summary>
public sealed class McpClient
{
    public sealed record Reply(bool Ok, string Text, bool Reachable);

    readonly Func<string> _url;
    readonly Func<string> _token;
    readonly HttpClient _http = new(new SocketsHttpHandler { UseProxy = false, ConnectTimeout = TimeSpan.FromSeconds(3) })
    {
        Timeout = Timeout.InfiniteTimeSpan,
    };
    volatile string? _session;
    string? _sessionUrl;
    int _id;

    public McpClient(Func<string> url, Func<string> token)
    {
        _url = url;
        _token = token;
    }

    public async Task<Reply> CallTool(string name, JsonNode? arguments, TimeSpan timeout, CancellationToken ct = default)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(timeout);
        int id = Interlocked.Increment(ref _id);
        var body = new JsonObject
        {
            ["jsonrpc"] = "2.0",
            ["id"] = id,
            ["method"] = "tools/call",
            ["params"] = new JsonObject { ["name"] = name, ["arguments"] = arguments ?? new JsonObject() },
        };
        string url = _url();
        if (_sessionUrl != url) { _session = null; _sessionUrl = url; }
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json"),
            };
            req.Headers.Accept.ParseAdd("application/json");
            req.Headers.Accept.ParseAdd("text/event-stream");
            // a fresh connection every call: a pooled one the game closed while idle would fail the send,
            // and a build is not safe to retry blindly
            req.Headers.ConnectionClose = true;
            if (_token() is { Length: > 0 } token) req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            if (_session != null) req.Headers.TryAddWithoutValidation("Mcp-Session-Id", _session);

            using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            if (resp.Headers.TryGetValues("Mcp-Session-Id", out var sid)) _session = sid.FirstOrDefault();
            string text = await resp.Content.ReadAsStringAsync(cts.Token);
            if (!resp.IsSuccessStatusCode)
            {
                if (resp.StatusCode == System.Net.HttpStatusCode.NotFound && _session != null) _session = null;
                return new Reply(false, $"The game's MCP port answered {(int)resp.StatusCode}: {Trim(text)}", true);
            }
            var json = resp.Content.Headers.ContentType?.MediaType == "text/event-stream" ? FromSse(text, id) : JsonNode.Parse(text);
            if (json?["error"] is JsonNode err)
                return new Reply(false, err["message"]?.GetValue<string>() ?? err.ToJsonString(), true);
            var result = json?["result"];
            var parts = result?["content"]?.AsArray()
                .Where(p => p?["type"]?.GetValue<string>() == "text")
                .Select(p => p!["text"]?.GetValue<string>() ?? "") ?? [];
            string joined = string.Join("\n", parts);
            bool isError = result?["isError"]?.GetValue<bool>() == true;
            return new Reply(!isError, joined, true);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return new Reply(false, $"The game did not answer within {timeout.TotalSeconds:0} seconds.", true);
        }
        catch (HttpRequestException ex)
        {
            return new Reply(false, $"Could not reach the game at {url}. Is Minecraft open with the AIBuild mod? ({ex.Message})", false);
        }
        catch (JsonException ex)
        {
            return new Reply(false, "The game's MCP port sent something that is not JSON: " + ex.Message, true);
        }
    }

    static JsonNode? FromSse(string text, int id)
    {
        JsonNode? last = null;
        foreach (var line in text.Split('\n'))
        {
            if (!line.StartsWith("data:")) continue;
            try
            {
                var node = JsonNode.Parse(line[5..].Trim());
                if (node?["id"]?.GetValue<int>() == id) return node;
                last = node;
            }
            catch (JsonException) { }
        }
        return last;
    }

    static string Trim(string s) => s.Length > 300 ? s[..300] + "..." : s;
}
