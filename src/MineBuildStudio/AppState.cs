using System.Text.Json;
using System.Text.Json.Serialization;

namespace MineBuildStudio;

/// <summary>Where the app keeps its files. <c>--data DIR</c> moves all of it (tests use a sandbox).</summary>
public static class AppPaths
{
    public static string DataRoot { get; private set; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MineBuildStudio");

    public static string LibraryDir { get; private set; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "MineBuild Studio");

    public static string AssetsDir => Path.Combine(DataRoot, "assets");
    public static string SettingsFile => Path.Combine(DataRoot, "settings.json");
    public static string AutosaveFile => Path.Combine(DataRoot, "autosave.mbs.json");
    public static string WebViewDir => Path.Combine(DataRoot, "WebView2");

    public static void UseDataRoot(string dir)
    {
        DataRoot = Path.GetFullPath(dir);
        LibraryDir = Path.Combine(DataRoot, "Library");
    }

    /// <summary>
    /// Version 0.1.0 was called AIBuild Studio and kept its files under that name. The first time the
    /// renamed app starts with the normal folders, it copies the settings, the autosave and the saved
    /// structures across. The old folders are left as they are. Returns how many structures came over.
    /// </summary>
    public static int CopyFromOldName(string? testRoot = null)
    {
        // testRoot stands in for both old places (--old DIR, for testing without touching real files)
        var oldData = testRoot != null ? Path.Combine(testRoot, "AIBuildStudio")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AIBuildStudio");
        var oldLibrary = testRoot != null ? Path.Combine(testRoot, "AIBuild Studio")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "AIBuild Studio");
        int structures = 0;
        try
        {
            if (!Directory.Exists(DataRoot) && Directory.Exists(oldData))
            {
                Directory.CreateDirectory(DataRoot);
                CopyIfThere(Path.Combine(oldData, "settings.json"), SettingsFile);
                CopyIfThere(Path.Combine(oldData, "autosave.aibs.json"), AutosaveFile);
            }
            if (!Directory.Exists(LibraryDir) && Directory.Exists(oldLibrary))
            {
                Directory.CreateDirectory(LibraryDir);
                foreach (var f in Directory.GetFiles(oldLibrary, "*.aibs.*"))
                {
                    var name = Path.GetFileName(f);
                    if (!name.EndsWith(".aibs.json", StringComparison.OrdinalIgnoreCase) && !name.EndsWith(".aibs.png", StringComparison.OrdinalIgnoreCase)) continue;
                    int cut = name.LastIndexOf(".aibs.", StringComparison.OrdinalIgnoreCase);
                    CopyIfThere(f, Path.Combine(LibraryDir, name[..cut] + ".mbs." + name[(cut + 6)..]));
                    if (name.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) structures++;
                }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        return structures;
    }

    static void CopyIfThere(string from, string to)
    {
        if (File.Exists(from) && !File.Exists(to)) File.Copy(from, to);
    }
}

public sealed class AppSettings
{
    public string McpUrl { get; set; } = "http://127.0.0.1:25586/mcp";
    public string McpToken { get; set; } = "";
    public string? JarPath { get; set; }
    public int[]? WindowBounds { get; set; }
    public bool WindowMaximized { get; set; }
    /// <summary>The folder the last export of each format went to.</summary>
    public Dictionary<string, string> ExportFolders { get; set; } = [];

    [JsonIgnore] public bool Transient { get; set; }

    static readonly JsonSerializerOptions Json = new() { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    public static AppSettings Load()
    {
        try
        {
            if (File.Exists(AppPaths.SettingsFile))
                return JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(AppPaths.SettingsFile), Json) ?? new AppSettings();
        }
        catch (Exception ex) when (ex is IOException or JsonException or UnauthorizedAccessException) { }
        return new AppSettings();
    }

    public void Save()
    {
        if (Transient) return;
        Directory.CreateDirectory(AppPaths.DataRoot);
        var tmp = AppPaths.SettingsFile + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(this, Json));
        File.Move(tmp, AppPaths.SettingsFile, true);
    }
}

public sealed class AppState
{
    public AppSettings Settings { get; }
    public GameAssets Assets { get; } = new();
    public McpClient Mcp { get; }
    public Library Library { get; } = new();

    public AppState(AppSettings settings)
    {
        Settings = settings;
        Mcp = new McpClient(() => Settings.McpUrl, () => Settings.McpToken);
    }

    public static string Version =>
        typeof(AppState).Assembly.GetCustomAttributes(typeof(System.Reflection.AssemblyInformationalVersionAttribute), false)
            .OfType<System.Reflection.AssemblyInformationalVersionAttribute>().FirstOrDefault()?.InformationalVersion?.Split('+')[0] ?? "0.0.0";
}
