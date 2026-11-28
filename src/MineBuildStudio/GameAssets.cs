using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace MineBuildStudio;

/// <summary>
/// Reads block models, block states, textures, names and tags out of the user's own Minecraft client
/// jar into one JSON bundle the editor loads. Nothing from the game is shipped with the app.
/// </summary>
public sealed class GameAssets
{
    /// <summary>Bump when the bundle layout changes so old caches are rebuilt.</summary>
    const int Format = 2;

    public sealed record JarInfo(string Path, string Version, bool Release);

    readonly object _gate = new();
    Task? _loading;

    public string State { get; private set; } = "idle"; // idle, loading, ready, error
    public string? Error { get; private set; }
    public string? JarPath { get; private set; }
    public string? Version { get; private set; }
    public string? BundlePath { get; private set; }

    static readonly JsonDocumentOptions ParseOptions = new() { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip };

    public Task Load(string? preferredJar, bool force = false)
    {
        lock (_gate)
        {
            if (_loading is { IsCompleted: false }) return _loading;
            if (!force && State == "ready") return Task.CompletedTask;
            State = "loading";
            Error = null;
            _loading = Task.Run(() => LoadCore(preferredJar));
            return _loading;
        }
    }

    void LoadCore(string? preferredJar)
    {
        try
        {
            JarInfo jar;
            if (!string.IsNullOrWhiteSpace(preferredJar))
            {
                if (!File.Exists(preferredJar)) throw new FileNotFoundException("The chosen Minecraft jar does not exist: " + preferredJar);
                jar = new JarInfo(Path.GetFullPath(preferredJar), Path.GetFileNameWithoutExtension(preferredJar), true);
            }
            else
            {
                jar = FindJars().FirstOrDefault() ?? throw new FileNotFoundException(
                    "No Minecraft client jar was found. Start the game once from the official launcher, or pick the jar in Settings.");
            }

            var fi = new FileInfo(jar.Path);
            string key = $"{Format}|{fi.FullName}|{fi.Length}|{fi.LastWriteTimeUtc.Ticks}";
            string hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..12].ToLowerInvariant();
            Directory.CreateDirectory(AppPaths.AssetsDir);
            string bundle = Path.Combine(AppPaths.AssetsDir, $"{Safe(jar.Version)}-{hash}.json");
            string version = jar.Version;
            if (!File.Exists(bundle))
            {
                var tmp = bundle + ".tmp";
                version = Build(jar.Path, tmp) ?? jar.Version;
                File.Move(tmp, bundle, true);
                // keep only the newest few bundles
                foreach (var old in new DirectoryInfo(AppPaths.AssetsDir).GetFiles("*.json").OrderByDescending(f => f.LastWriteTimeUtc).Skip(3))
                    try { old.Delete(); } catch (IOException) { }
            }
            else
            {
                version = ReadVersion(jar.Path) ?? jar.Version;
            }
            JarPath = jar.Path;
            Version = version;
            BundlePath = bundle;
            State = "ready";
        }
        catch (Exception ex)
        {
            Error = ex.Message;
            State = "error";
        }
    }

    static string Safe(string s) => Regex.Replace(s, @"[^A-Za-z0-9._-]", "_");

    // ------------------------------------------------------------------ finding the jar

    /// <summary>Client jars on this PC, newest release first.</summary>
    public static List<JarInfo> FindJars()
    {
        var found = new List<(JarInfo info, DateTime time)>();
        string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        void VersionsFolder(string root)
        {
            if (!Directory.Exists(root)) return;
            foreach (var dir in Directory.EnumerateDirectories(root))
            {
                string v = Path.GetFileName(dir);
                string jar = Path.Combine(dir, v + ".jar");
                if (File.Exists(jar)) Add(jar, v);
            }
        }
        void Add(string jar, string v)
        {
            try { found.Add((new JarInfo(jar, v, IsRelease(v)), File.GetLastWriteTimeUtc(jar))); }
            catch (IOException) { }
        }

        VersionsFolder(Path.Combine(appData, ".minecraft", "versions"));
        VersionsFolder(Path.Combine(appData, "ModrinthApp", "meta", "versions"));
        VersionsFolder(Path.Combine(home, "curseforge", "minecraft", "Install", "versions"));
        var prism = Path.Combine(appData, "PrismLauncher", "libraries", "com", "mojang", "minecraft");
        if (Directory.Exists(prism))
            foreach (var dir in Directory.EnumerateDirectories(prism))
            {
                string v = Path.GetFileName(dir);
                string jar = Path.Combine(dir, $"minecraft-{v}-client.jar");
                if (File.Exists(jar)) Add(jar, v);
            }

        return found
            .GroupBy(f => f.info.Path, StringComparer.OrdinalIgnoreCase).Select(g => g.First())
            .OrderByDescending(f => f.info.Release)
            .ThenByDescending(f => f.info.Release ? VersionKey(f.info.Version) : "")
            .ThenByDescending(f => f.time)
            .Select(f => f.info).ToList();
    }

    static bool IsRelease(string v) => Regex.IsMatch(v, @"^\d+(\.\d+)+$");

    /// <summary>Sortable key: each numeric part padded, so 26.3 sorts above 1.21.11.</summary>
    static string VersionKey(string v) => string.Join(".", v.Split('.').Select(p => p.PadLeft(6, '0')));

    static string? ReadVersion(string jarPath)
    {
        try
        {
            using var zip = ZipFile.OpenRead(jarPath);
            return ReadVersion(zip);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException) { return null; }
    }

    string? _dataVersionJar;
    int? _dataVersion;

    /// <summary>
    /// The jar's world data version ("world_version" in version.json, 5023 for 26.3), which schematic
    /// files carry so the game and the mods know which Minecraft wrote them.
    /// </summary>
    public int? DataVersion()
    {
        var jar = JarPath;
        if (jar == null) return null;
        if (_dataVersionJar == jar) return _dataVersion;
        int? v = null;
        try
        {
            using var zip = ZipFile.OpenRead(jar);
            if (zip.GetEntry("version.json") is { } e)
            {
                using var s = e.Open();
                using var doc = JsonDocument.Parse(s, ParseOptions);
                if (doc.RootElement.TryGetProperty("world_version", out var w) && w.TryGetInt32(out int n)) v = n;
            }
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or JsonException or UnauthorizedAccessException) { }
        (_dataVersionJar, _dataVersion) = (jar, v);
        return v;
    }

    static string? ReadVersion(ZipArchive zip)
    {
        var e = zip.GetEntry("version.json");
        if (e == null) return null;
        using var s = e.Open();
        using var doc = JsonDocument.Parse(s, ParseOptions);
        return doc.RootElement.TryGetProperty("name", out var n) ? n.GetString()
             : doc.RootElement.TryGetProperty("id", out var id) ? id.GetString() : null;
    }

    // ------------------------------------------------------------------ building the bundle

    /// <summary>Writes the bundle; returns the game version from the jar.</summary>
    static string? Build(string jarPath, string outPath)
    {
        using var zip = ZipFile.OpenRead(jarPath);
        const string bs = "assets/minecraft/blockstates/", md = "assets/minecraft/models/", tx = "assets/minecraft/textures/";
        if (zip.GetEntry(bs + "stone.json") == null)
            throw new InvalidDataException("That jar has no block states, so it is not a Minecraft client jar: " + jarPath);
        string? version = ReadVersion(zip);

        var blockstates = new SortedDictionary<string, JsonDocument>(StringComparer.Ordinal);
        foreach (var e in zip.Entries)
            if (e.FullName.StartsWith(bs) && e.FullName.EndsWith(".json") && e.FullName.IndexOf('/', bs.Length) < 0)
                blockstates[e.FullName[bs.Length..^5]] = Parse(e);

        // models: every block model, then any parent they reach outside models/block
        var models = new SortedDictionary<string, JsonDocument>(StringComparer.Ordinal);
        foreach (var e in zip.Entries)
            if (e.FullName.StartsWith(md + "block/") && e.FullName.EndsWith(".json"))
                models[e.FullName[md.Length..^5]] = Parse(e);
        var queue = new Queue<string>(models.Keys);
        while (queue.Count > 0)
        {
            var m = models[queue.Dequeue()];
            if (m.RootElement.TryGetProperty("parent", out var p) && p.GetString() is { } parent)
            {
                string name = StripNs(parent);
                if (!models.ContainsKey(name) && zip.GetEntry(md + name + ".json") is { } pe)
                {
                    models[name] = Parse(pe);
                    queue.Enqueue(name);
                }
            }
        }

        // textures referenced by models, plus the fluids (their models carry only a particle texture)
        var textureNames = new SortedSet<string>(StringComparer.Ordinal) { "block/water_still", "block/lava_still" };
        foreach (var m in models.Values)
            if (m.RootElement.TryGetProperty("textures", out var t) && t.ValueKind == JsonValueKind.Object)
                foreach (var prop in t.EnumerateObject())
                {
                    // since 1.21.x an entry can also be {"sprite": "block/glass", "force_translucent": true}
                    var val = prop.Value;
                    if (val.ValueKind == JsonValueKind.Object && val.TryGetProperty("sprite", out var sprite)) val = sprite;
                    if (val.ValueKind == JsonValueKind.String && val.GetString() is { } v && !v.StartsWith('#'))
                        textureNames.Add(StripNs(v));
                }
        // colours for banners and the wool-faced fallbacks
        foreach (var e in zip.Entries)
            if (e.FullName.StartsWith(tx + "block/") && e.FullName.EndsWith("_wool.png"))
                textureNames.Add(e.FullName[tx.Length..^4]);

        var names = new SortedDictionary<string, string>(StringComparer.Ordinal);
        if (zip.GetEntry("assets/minecraft/lang/en_us.json") is { } lang)
        {
            using var doc = Parse(lang);
            foreach (var prop in doc.RootElement.EnumerateObject())
                if (prop.Name.StartsWith("block.minecraft.") && prop.Name.IndexOf('.', 16) < 0 && prop.Value.ValueKind == JsonValueKind.String)
                    names[prop.Name[16..]] = prop.Value.GetString()!;
        }

        var tags = ReadTags(zip);

        using var fs = File.Create(outPath);
        using var w = new Utf8JsonWriter(fs);
        w.WriteStartObject();
        w.WriteNumber("format", Format);
        w.WriteString("version", version ?? Path.GetFileNameWithoutExtension(jarPath));
        w.WriteString("jar", jarPath);

        w.WriteStartObject("blockstates");
        foreach (var (k, doc) in blockstates) { w.WritePropertyName(k); doc.WriteTo(w); doc.Dispose(); }
        w.WriteEndObject();

        w.WriteStartObject("models");
        foreach (var (k, doc) in models) { w.WritePropertyName(k); doc.WriteTo(w); doc.Dispose(); }
        w.WriteEndObject();

        w.WriteStartObject("textures");
        foreach (var name in textureNames)
        {
            var e = zip.GetEntry(tx + name + ".png");
            if (e == null) continue;
            using var s = e.Open();
            using var ms = new MemoryStream();
            s.CopyTo(ms);
            w.WriteString(name, "data:image/png;base64," + Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length));
        }
        w.WriteEndObject();

        w.WriteStartObject("names");
        foreach (var (k, v) in names) w.WriteString(k, v);
        w.WriteEndObject();

        w.WriteStartObject("tags");
        foreach (var (k, ids) in tags)
        {
            w.WriteStartArray(k);
            foreach (var id in ids) w.WriteStringValue(id);
            w.WriteEndArray();
        }
        w.WriteEndObject();

        w.WriteEndObject();
        w.Flush();
        return version;
    }

    static SortedDictionary<string, SortedSet<string>> ReadTags(ZipArchive zip)
    {
        const string root = "data/minecraft/tags/block/";
        var raw = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        foreach (var e in zip.Entries)
        {
            if (!e.FullName.StartsWith(root) || !e.FullName.EndsWith(".json")) continue;
            using var doc = Parse(e);
            var list = new List<string>();
            if (doc.RootElement.TryGetProperty("values", out var values) && values.ValueKind == JsonValueKind.Array)
                foreach (var v in values.EnumerateArray())
                {
                    string? s = v.ValueKind == JsonValueKind.String ? v.GetString()
                              : v.ValueKind == JsonValueKind.Object && v.TryGetProperty("id", out var id) ? id.GetString() : null;
                    if (s != null) list.Add(s);
                }
            raw[e.FullName[root.Length..^5]] = list;
        }
        var resolved = new SortedDictionary<string, SortedSet<string>>(StringComparer.Ordinal);
        SortedSet<string> Resolve(string tag, HashSet<string> seen)
        {
            if (resolved.TryGetValue(tag, out var done)) return done;
            var set = new SortedSet<string>(StringComparer.Ordinal);
            if (!seen.Add(tag) || !raw.TryGetValue(tag, out var vals)) return set;
            foreach (var v in vals)
            {
                if (v.StartsWith('#')) set.UnionWith(Resolve(StripNs(v[1..]), seen));
                else set.Add(StripNs(v));
            }
            resolved[tag] = set;
            return set;
        }
        foreach (var tag in raw.Keys.ToList()) Resolve(tag, new HashSet<string>());
        return resolved;
    }

    static string StripNs(string s) => s.StartsWith("minecraft:") ? s[10..] : s;

    static JsonDocument Parse(ZipArchiveEntry e)
    {
        using var s = e.Open();
        return JsonDocument.Parse(s, ParseOptions);
    }
}
