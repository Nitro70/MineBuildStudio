using System.Text;
using System.Text.RegularExpressions;

namespace AIBuildStudio;

/// <summary>Saved structures: one <c>NAME.aibs.json</c> per structure plus a <c>NAME.aibs.png</c> picture.</summary>
public sealed class Library
{
    public const string Ext = ".aibs.json";
    public const string PicExt = ".aibs.png";

    public string Dir => AppPaths.LibraryDir;

    public sealed record Entry(string Name, DateTime Modified, long Bytes, int? Blocks, int[]? Size, bool HasPicture);

    static readonly Regex InfoBlocks = new("\"blocks\"\\s*:\\s*(\\d+)");
    static readonly Regex InfoSize = new("\"size\"\\s*:\\s*\\[\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\]");

    public List<Entry> List()
    {
        if (!Directory.Exists(Dir)) return [];
        var list = new List<Entry>();
        foreach (var f in new DirectoryInfo(Dir).GetFiles("*" + Ext))
        {
            string name = f.Name[..^Ext.Length];
            int? blocks = null;
            int[]? size = null;
            try
            {
                // the "info" object is written first, so the head of the file is enough
                using var s = f.OpenRead();
                var buf = new byte[4096];
                int n = s.Read(buf, 0, buf.Length);
                var head = Encoding.UTF8.GetString(buf, 0, n);
                int cut = head.IndexOf("\"cells\"", StringComparison.Ordinal);
                if (cut > 0) head = head[..cut];
                if (InfoBlocks.Match(head) is { Success: true } mb) blocks = int.Parse(mb.Groups[1].Value);
                if (InfoSize.Match(head) is { Success: true } ms)
                    size = [int.Parse(ms.Groups[1].Value), int.Parse(ms.Groups[2].Value), int.Parse(ms.Groups[3].Value)];
            }
            catch (IOException) { }
            list.Add(new Entry(name, f.LastWriteTime, f.Length, blocks, size, File.Exists(Path.Combine(Dir, name + PicExt))));
        }
        return list.OrderByDescending(e => e.Modified).ToList();
    }

    /// <summary>A name that is safe as a file name, or an error.</summary>
    public static string CleanName(string? name)
    {
        var s = (name ?? "").Trim();
        foreach (var c in Path.GetInvalidFileNameChars()) s = s.Replace(c.ToString(), "");
        s = s.Trim().TrimEnd('.');
        if (s.Length > 80) s = s[..80].Trim();
        if (s.Length == 0) throw new ArgumentException("Give the structure a name.");
        if (Regex.IsMatch(s, @"^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(\..*)?$", RegexOptions.IgnoreCase)) s = "_" + s;
        return s;
    }

    public string PathOf(string name) => Path.Combine(Dir, CleanName(name) + Ext);
    public string PicturePathOf(string name) => Path.Combine(Dir, CleanName(name) + PicExt);

    public bool Exists(string name) => File.Exists(PathOf(name));

    public void Save(string name, string json, byte[]? png)
    {
        Directory.CreateDirectory(Dir);
        var path = PathOf(name);
        var tmp = $"{path}.{Guid.NewGuid():N}.tmp";
        File.WriteAllText(tmp, json, new UTF8Encoding(false));
        File.Move(tmp, path, true);
        var pic = PicturePathOf(name);
        if (png != null) File.WriteAllBytes(pic, png);
        else if (File.Exists(pic)) File.Delete(pic);
    }

    public string Load(string name)
    {
        var path = PathOf(name);
        if (!File.Exists(path)) throw new FileNotFoundException("There is no saved structure called " + name);
        return File.ReadAllText(path);
    }

    /// <summary>Moves the structure and its picture to the Recycle Bin.</summary>
    public void Delete(string name)
    {
        foreach (var p in new[] { PathOf(name), PicturePathOf(name) })
            if (File.Exists(p))
                Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile(p,
                    Microsoft.VisualBasic.FileIO.UIOption.OnlyErrorDialogs, Microsoft.VisualBasic.FileIO.RecycleOption.SendToRecycleBin);
    }
}
