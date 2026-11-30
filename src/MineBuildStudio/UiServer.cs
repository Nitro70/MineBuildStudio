using System.Diagnostics;
using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace MineBuildStudio;

/// <summary>Local HTTP server for the app's own window: the editor page and a small JSON API.</summary>
public static class UiServer
{
    /// <summary>Serve the page from this folder instead of the embedded copy (<c>--www</c>, for development).</summary>
    public static string? DiskRoot { get; set; }

    public sealed record SaveReq(string Name, JsonNode Data, string? Picture, bool Overwrite);
    public sealed record NameReq(string Name);
    public sealed record SettingsReq(string? McpUrl, string? McpToken, string? JarPath, bool? ClearJar);
    public sealed record ExportReq(string Format, string? Name, string? Author, int[] Size, int[] Offset, string[] Palette, int[] Cells, int[]? Preview);

    /// <summary>
    /// Asks where to save an export with the window's Save As dialog: (folder, file name, filter) to the
    /// chosen path, or null when cancelled. Not set when there is no window (headless testing): exports
    /// then go straight into the library's Exports folder.
    /// </summary>
    public static Func<string, string, string, Task<string?>>? AskSavePath { get; set; }
    static string? _lastExport;

    static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    static readonly SemaphoreSlim AutosaveGate = new(1, 1);

    public static async Task<WebApplication> Start(AppState s, int port)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls($"http://127.0.0.1:{port}");
        builder.WebHost.ConfigureKestrel(o => o.Limits.MaxRequestBodySize = 1L << 30);
        var app = builder.Build();

        // Only our own window may call the API: the Host check stops DNS rebinding, the Origin check
        // stops other pages posting to us.
        app.Use(async (ctx, next) =>
        {
            if (ctx.Request.Host.Host is not ("127.0.0.1" or "localhost")) { ctx.Response.StatusCode = 421; return; }
            if (ctx.Request.Path.StartsWithSegments("/api") && ctx.Request.Method != "GET")
            {
                var origin = ctx.Request.Headers.Origin.ToString();
                if (origin.Length > 0 && origin != $"http://127.0.0.1:{port}" && origin != $"http://localhost:{port}")
                { ctx.Response.StatusCode = 403; return; }
            }
            ctx.Response.Headers.CacheControl = "no-store";
            try { await next(); }
            catch (Exception ex) when (ex is ArgumentException or IOException or UnauthorizedAccessException or JsonException
                                          or InvalidOperationException or FormatException or InvalidDataException)
            {
                ctx.Response.StatusCode = 400;
                ctx.Response.ContentType = "application/json";
                await ctx.Response.WriteAsync(JsonSerializer.Serialize(new { error = ex.Message }));
            }
        });

        object Info() => new
        {
            version = AppState.Version,
            assets = new { state = s.Assets.State, error = s.Assets.Error, version = s.Assets.Version, jar = s.Assets.JarPath },
            jars = GameAssets.FindJars().Select(j => new { path = j.Path, version = j.Version, release = j.Release }),
            settings = new { mcpUrl = s.Settings.McpUrl, tokenSet = s.Settings.McpToken.Length > 0, jarPath = s.Settings.JarPath },
            libraryDir = AppPaths.LibraryDir,
        };

        app.MapGet("/api/info", () => Results.Json(Info(), Json));

        app.MapGet("/api/assets", async () =>
        {
            await s.Assets.Load(s.Settings.JarPath);
            if (s.Assets.State != "ready" || s.Assets.BundlePath == null)
                return Results.Json(new { error = s.Assets.Error ?? "The game files are not ready." }, Json, statusCode: 503);
            return Results.File(s.Assets.BundlePath, "application/json");
        });

        app.MapPost("/api/settings", async (SettingsReq r) =>
        {
            bool reload = false;
            if (r.McpUrl != null)
            {
                if (!Uri.TryCreate(r.McpUrl.Trim(), UriKind.Absolute, out var u) || (u.Scheme != "http" && u.Scheme != "https"))
                    throw new ArgumentException("The MCP address must look like http://127.0.0.1:25586/mcp");
                s.Settings.McpUrl = u.ToString();
            }
            if (r.McpToken != null) s.Settings.McpToken = r.McpToken.Trim();
            if (r.ClearJar == true) { s.Settings.JarPath = null; reload = true; }
            else if (!string.IsNullOrWhiteSpace(r.JarPath))
            {
                var p = r.JarPath.Trim().Trim('"');
                if (!File.Exists(p) || !p.EndsWith(".jar", StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("That is not a .jar file: " + p);
                s.Settings.JarPath = Path.GetFullPath(p);
                reload = true;
            }
            s.Settings.Save();
            if (reload) await s.Assets.Load(s.Settings.JarPath, force: true);
            return Results.Json(Info(), Json);
        });

        // ---------------------------------------------------------------- the game, through MCP
        app.MapGet("/api/status", async () =>
        {
            var r = await s.Mcp.CallTool("get_status", null, TimeSpan.FromSeconds(5));
            return Results.Json(new { ok = r.Ok, reachable = r.Reachable, text = r.Text }, Json);
        });

        app.MapPost("/api/build", async (HttpContext ctx) =>
        {
            var args = await JsonNode.ParseAsync(ctx.Request.Body) as JsonObject
                       ?? throw new JsonException("expected a JSON object");
            if (args["blocks"] is not JsonArray { Count: > 0 }) throw new ArgumentException("Nothing to build.");
            if (args["origin"] is not JsonObject) throw new ArgumentException("The build needs an origin.");
            var r = await s.Mcp.CallTool("build", args, TimeSpan.FromHours(3), ctx.RequestAborted);
            return Results.Json(new { ok = r.Ok, reachable = r.Reachable, text = r.Text }, Json);
        });

        app.MapPost("/api/undo", async () =>
        {
            var r = await s.Mcp.CallTool("undo", null, TimeSpan.FromMinutes(10));
            return Results.Json(new { ok = r.Ok, reachable = r.Reachable, text = r.Text }, Json);
        });

        app.MapPost("/api/cancel", async () =>
        {
            var r = await s.Mcp.CallTool("cancel", null, TimeSpan.FromSeconds(15));
            return Results.Json(new { ok = r.Ok, reachable = r.Reachable, text = r.Text }, Json);
        });

        // ---------------------------------------------------------------- saved structures
        app.MapGet("/api/library", () => Results.Json(new { dir = s.Library.Dir, items = s.Library.List() }, Json));

        app.MapGet("/api/library/file", (string name) => Results.Text(s.Library.Load(name), "application/json"));

        app.MapGet("/api/library/picture", (string name) =>
        {
            var p = s.Library.PicturePathOf(name);
            return File.Exists(p) ? Results.File(File.ReadAllBytes(p), "image/png") : Results.NotFound();
        });

        app.MapPost("/api/library/save", (SaveReq r) =>
        {
            var name = Library.CleanName(r.Name);
            if (!r.Overwrite && s.Library.Exists(name)) return Results.Json(new { exists = true, name }, Json);
            byte[]? png = null;
            const string prefix = "data:image/png;base64,";
            if (r.Picture is { } pic && pic.StartsWith(prefix)) png = Convert.FromBase64String(pic[prefix.Length..]);
            s.Library.Save(name, r.Data.ToJsonString(), png);
            return Results.Json(new { saved = true, name }, Json);
        });

        app.MapPost("/api/library/delete", (NameReq r) => { s.Library.Delete(r.Name); return Results.Json(new { ok = true }, Json); });

        app.MapPost("/api/library/reveal", () =>
        {
            Directory.CreateDirectory(s.Library.Dir);
            using var p = Process.Start(new ProcessStartInfo("explorer.exe", $"\"{s.Library.Dir}\"") { UseShellExecute = true });
            return Results.Json(new { ok = true }, Json);
        });

        // ---------------------------------------------------------------- schematic export
        app.MapPost("/api/export", async (HttpContext ctx) =>
        {
            var r = await JsonSerializer.DeserializeAsync<ExportReq>(ctx.Request.Body, Json) ?? throw new JsonException("expected a JSON object");
            var format = Schematics.Get(r.Format);
            int dataVersion = s.Assets.DataVersion()
                ?? throw new InvalidOperationException("The Minecraft jar does not say which data version it is, so the file cannot be marked with it.");
            var name = string.IsNullOrWhiteSpace(r.Name) ? "Untitled" : r.Name.Trim();
            var bytes = Schematics.Write(format.Id, new Schematics.Blocks(name, r.Author ?? "", r.Size, r.Offset, r.Palette, r.Cells, r.Preview, dataVersion));
            var fileName = ExportFileName(name, format);
            string path;
            if (AskSavePath is { } ask)
            {
                var chosen = await ask(ExportFolder(s, format.Id), fileName, format.Filter);
                if (chosen == null) return Results.Json(new { cancelled = true }, Json);
                path = chosen;
            }
            else
            {
                var dir = Path.Combine(AppPaths.LibraryDir, "Exports");
                Directory.CreateDirectory(dir);
                path = Path.Combine(dir, fileName);
            }
            var tmp = $"{path}.{Guid.NewGuid():N}.tmp";
            await File.WriteAllBytesAsync(tmp, bytes);
            File.Move(tmp, path, true);
            _lastExport = path;
            s.Settings.ExportFolders[format.Id] = Path.GetDirectoryName(path)!;
            try { s.Settings.Save(); } catch (IOException) { } // the file is written; only the remembered folder is lost
            return Results.Json(new { saved = true, path, bytes = bytes.Length, dataVersion }, Json);
        });

        // ---------------------------------------------------------------- opening a schematic
        // The page sends the file's bytes (from the file picker or a drop); the answer is the blocks as a
        // structure the editor loads like its own, with the player at 0,0,0.
        app.MapPost("/api/import", async (HttpContext ctx, string? name) =>
        {
            const int maxFile = 256 << 20;
            using var ms = new MemoryStream();
            await ctx.Request.Body.CopyToAsync(ms, ctx.RequestAborted);
            if (ms.Length == 0) throw new ArgumentException("The file is empty.");
            if (ms.Length > maxFile) throw new ArgumentException("That file is bigger than 256 MB, more than the app opens.");
            var r = SchematicReader.Read(ms.ToArray(), name ?? "");
            if (r.Cells.Count == 0) throw new InvalidDataException("That schematic has no blocks in it, only air.");
            // where the box goes: where the file says from the player, else just in front (north) of the player
            bool byFile = r.Offset is { } off && off.All(v => Math.Abs((long)v) <= 20_000);
            int[] at = byFile ? r.Offset! : [-(r.Size[0] / 2), 0, -r.Size[2]];
            var cells = new int[r.Cells.Count];
            for (int i = 0; i < cells.Length; i += 4)
            {
                cells[i] = r.Cells[i] + at[0];
                cells[i + 1] = r.Cells[i + 1] + at[1];
                cells[i + 2] = r.Cells[i + 2] + at[2];
                cells[i + 3] = r.Cells[i + 3];
            }
            return Results.Json(new
            {
                structure = new { format = "minebuild-studio", version = 1, name = r.Name, marker = new[] { 0, 0, 0 }, palette = r.Palette, cells },
                info = new
                {
                    format = r.Format, blocks = cells.Length / 4, size = r.Size, placedByFile = byFile,
                    blockEntities = r.BlockEntities, entities = r.Entities, dataVersion = r.DataVersion, gameDataVersion = s.Assets.DataVersion(),
                },
            }, Json);
        });

        app.MapPost("/api/export/reveal", () =>
        {
            if (_lastExport == null || !File.Exists(_lastExport)) throw new FileNotFoundException("The exported file is not there any more.");
            using var p = Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{_lastExport}\"") { UseShellExecute = true });
            return Results.Json(new { ok = true }, Json);
        });

        // ---------------------------------------------------------------- autosave of the open structure
        app.MapGet("/api/autosave", () =>
            File.Exists(AppPaths.AutosaveFile) ? Results.Text(File.ReadAllText(AppPaths.AutosaveFile), "application/json") : Results.NoContent());

        app.MapPost("/api/autosave", async (HttpContext ctx) =>
        {
            using var reader = new StreamReader(ctx.Request.Body);
            var body = await reader.ReadToEndAsync();
            using (JsonDocument.Parse(body)) { } // refuse anything that is not JSON
            Directory.CreateDirectory(AppPaths.DataRoot);
            // one write at a time, each through its own temporary file
            await AutosaveGate.WaitAsync();
            try
            {
                var tmp = $"{AppPaths.AutosaveFile}.{Guid.NewGuid():N}.tmp";
                await File.WriteAllTextAsync(tmp, body);
                File.Move(tmp, AppPaths.AutosaveFile, true);
            }
            finally { AutosaveGate.Release(); }
            return Results.Json(new { ok = true }, Json);
        });

        // ---------------------------------------------------------------- the page itself
        var asm = Assembly.GetExecutingAssembly();
        // MSBuild names resources in subfolders with a backslash (www/js\x.js); map them to URL paths
        var files = asm.GetManifestResourceNames().Where(n => n.StartsWith("www/"))
                       .ToDictionary(n => n[4..].Replace('\\', '/'), n => n, StringComparer.OrdinalIgnoreCase);
        app.MapGet("/{**path}", (string? path) =>
        {
            path = string.IsNullOrEmpty(path) ? "index.html" : path;
            if (path.Contains("..")) return Results.NotFound();
            Stream? stream = null;
            if (DiskRoot != null)
            {
                var root = DiskRoot.TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
                var full = Path.GetFullPath(Path.Combine(root, path));
                if (full.StartsWith(root, StringComparison.OrdinalIgnoreCase) && File.Exists(full)) stream = File.OpenRead(full);
            }
            else if (files.TryGetValue(path, out var res)) stream = asm.GetManifestResourceStream(res);
            if (stream == null) return Results.NotFound();
            var type = Path.GetExtension(path) switch
            {
                ".html" => "text/html; charset=utf-8", ".js" => "text/javascript; charset=utf-8", ".css" => "text/css; charset=utf-8",
                ".svg" => "image/svg+xml", ".png" => "image/png", ".ico" => "image/x-icon", ".txt" => "text/plain; charset=utf-8",
                _ => "application/octet-stream",
            };
            return Results.Stream(stream, type);
        });

        await app.StartAsync();
        return app;
    }

    /// <summary>
    /// The structure's name as a file name. A structure file's name is also its id in
    /// /place template, which only takes lower case letters, digits and _ . -
    /// </summary>
    static string ExportFileName(string name, Schematics.Format format)
    {
        var clean = Library.CleanName(name);
        if (format.Id == "nbt")
        {
            clean = System.Text.RegularExpressions.Regex.Replace(clean.ToLowerInvariant(), "[^a-z0-9_.-]+", "_").Trim('_', '.');
            if (clean.Length == 0) clean = "structure";
        }
        return clean + format.Ext;
    }

    /// <summary>
    /// Where the Save As dialog opens: the last folder used for this format, else the folder the mod
    /// that loads it reads from (WorldEdit's schematics, Litematica's schematics) when it exists, else
    /// the library's Exports folder.
    /// </summary>
    static string ExportFolder(AppState s, string format)
    {
        if (s.Settings.ExportFolders.TryGetValue(format, out var last) && Directory.Exists(last)) return last;
        foreach (var game in MinecraftFolders(s.Assets.JarPath))
        {
            var dir = format switch
            {
                "schem" => Path.Combine(game, "config", "worldedit", "schematics"),
                "litematic" => Path.Combine(game, "schematics"),
                _ => null,
            };
            if (dir != null && Directory.Exists(dir)) return dir;
        }
        var exports = Path.Combine(AppPaths.LibraryDir, "Exports");
        Directory.CreateDirectory(exports);
        return exports;
    }

    /// <summary>The game folder of the jar in use (GAME\versions\V\V.jar), then the official launcher's.</summary>
    static IEnumerable<string> MinecraftFolders(string? jar)
    {
        if (jar != null && Directory.GetParent(jar)?.Parent is { } versions
            && versions.Name.Equals("versions", StringComparison.OrdinalIgnoreCase) && versions.Parent != null)
            yield return versions.Parent.FullName;
        yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), ".minecraft");
    }
}
