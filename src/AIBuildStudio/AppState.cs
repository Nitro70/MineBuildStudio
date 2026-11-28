using System.Text.Json;
using System.Text.Json.Serialization;

namespace AIBuildStudio;

/// <summary>Where the app keeps its files. <c>--data DIR</c> moves all of it (tests use a sandbox).</summary>
public static class AppPaths
{
    public static string DataRoot { get; private set; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AIBuildStudio");

    public static string LibraryDir { get; private set; } =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "AIBuild Studio");

    public static string AssetsDir => Path.Combine(DataRoot, "assets");
    public static string SettingsFile => Path.Combine(DataRoot, "settings.json");
    public static string AutosaveFile => Path.Combine(DataRoot, "autosave.aibs.json");
    public static string WebViewDir => Path.Combine(DataRoot, "WebView2");

    public static void UseDataRoot(string dir)
    {
        DataRoot = Path.GetFullPath(dir);
        LibraryDir = Path.Combine(DataRoot, "Library");
    }
}

public sealed class AppSettings
{
    public string McpUrl { get; set; } = "http://127.0.0.1:25586/mcp";
    public string McpToken { get; set; } = "";
    public string? JarPath { get; set; }
    public int[]? WindowBounds { get; set; }
    public bool WindowMaximized { get; set; }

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
