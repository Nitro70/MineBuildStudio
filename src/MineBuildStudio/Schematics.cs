using System.Text.RegularExpressions;

namespace MineBuildStudio;

/// <summary>
/// The structure as a file other tools load: a Sponge schematic v2 (.schem: WorldEdit,
/// FastAsyncWorldEdit, Axiom), a Litematica schematic (.litematic) or the game's own structure file
/// (.nbt: structure blocks and /place template).
/// </summary>
public static class Schematics
{
    public sealed record Format(string Id, string Ext, string Filter);

    public static readonly Format[] All =
    [
        new("schem", ".schem", "WorldEdit schematic (*.schem)|*.schem"),
        new("litematic", ".litematic", "Litematica schematic (*.litematic)|*.litematic"),
        new("nbt", ".nbt", "Minecraft structure file (*.nbt)|*.nbt"),
    ];

    public static Format Get(string? id) => All.FirstOrDefault(f => f.Id == id) ?? throw new ArgumentException("Unknown export format: " + id);

    /// <summary>
    /// What to write. <c>Size</c> is x, y, z. <c>Cells</c> holds x, y, z and a <c>Palette</c> index for every
    /// block, counted from the box's low corner. <c>Offset</c> is that corner minus the cell the player stands
    /// in, which is where WorldEdit's //paste puts it. <c>Preview</c> is a square ARGB picture for Litematica.
    /// </summary>
    public sealed record Blocks(string Name, string Author, int[] Size, int[] Offset, string[] Palette, int[] Cells, int[]? Preview, int DataVersion);

    public const long MaxVolume = 50_000_000;
    const string Air = "minecraft:air";
    static readonly Regex IdPattern = new(@"^[a-z0-9_.-]+:[a-z0-9_./-]+\z");
    static readonly Regex PropPattern = new(@"^[a-z0-9_]+\z");

    public static byte[] Write(string format, Blocks b)
    {
        Check(b);
        return Get(format).Id switch
        {
            "schem" => Sponge(b),
            "litematic" => Litematic(b),
            _ => Structure(b),
        };
    }

    static void Check(Blocks b)
    {
        if (b.Palette is null || b.Cells is null) throw new ArgumentException("Nothing to export.");
        if (b.Size is not { Length: 3 } || b.Size.Any(v => v < 1 || v > 65535))
            throw new ArgumentException("A schematic can be at most 65,535 blocks along each side.");
        long volume = (long)b.Size[0] * b.Size[1] * b.Size[2];
        if (volume > MaxVolume)
            throw new ArgumentException($"That box is {volume:N0} cells; one export holds up to {MaxVolume:N0}. Select a part and export that.");
        if (b.Offset is not { Length: 3 }) throw new ArgumentException("The export needs an offset.");
        if (b.Palette.Length == 0 || b.Cells.Length == 0 || b.Cells.Length % 4 != 0) throw new ArgumentException("Nothing to export.");
        for (int i = 0; i < b.Cells.Length; i += 4)
        {
            if ((uint)b.Cells[i] >= (uint)b.Size[0] || (uint)b.Cells[i + 1] >= (uint)b.Size[1] || (uint)b.Cells[i + 2] >= (uint)b.Size[2])
                throw new ArgumentException("A block lies outside the export box.");
            if ((uint)b.Cells[i + 3] >= (uint)b.Palette.Length) throw new ArgumentException("A block points past the palette.");
        }
    }

    // ------------------------------------------------------------------ block states

    public sealed record State(string Name, SortedDictionary<string, string> Props)
    {
        public string Text => Props.Count == 0 ? Name : $"{Name}[{string.Join(',', Props.Select(p => p.Key + "=" + p.Value))}]";

        public NbtCompound Tag()
        {
            var t = new NbtCompound().Put("Name", Name);
            if (Props.Count > 0)
            {
                var p = new NbtCompound();
                foreach (var (k, v) in Props) p.Put(k, v);
                t.Put("Properties", p);
            }
            return t;
        }
    }

    /// <summary>"oak_stairs[facing=east,half=bottom]" to its id with the namespace and its properties.</summary>
    public static State Parse(string text)
    {
        text = (text ?? "").Trim();
        int br = text.IndexOf('[');
        string name = (br < 0 ? text : text[..br]).Trim();
        if (!name.Contains(':')) name = "minecraft:" + name;
        if (!IdPattern.IsMatch(name)) throw new ArgumentException("Not a block: " + text);
        var props = new SortedDictionary<string, string>(StringComparer.Ordinal);
        if (br >= 0)
        {
            if (!text.EndsWith(']')) throw new ArgumentException("Not a block state: " + text);
            foreach (var part in text[(br + 1)..^1].Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            {
                int eq = part.IndexOf('=');
                if (eq <= 0 || eq == part.Length - 1) throw new ArgumentException("Not a block state: " + text);
                string key = part[..eq].Trim(), value = part[(eq + 1)..].Trim();
                if (!PropPattern.IsMatch(key) || !PropPattern.IsMatch(value)) throw new ArgumentException("Not a block state: " + text);
                props[key] = value;
            }
        }
        return new State(name, props);
    }

    /// <summary>
    /// The palette with every state written one way and each written once. With <paramref name="airFirst"/>
    /// air is entry 0 (empty cells). Returns the states and, for each input index, its new index.
    /// </summary>
    static (List<State> States, int[] Map) Normalise(string[] palette, bool airFirst)
    {
        var states = new List<State>();
        var index = new Dictionary<string, int>(StringComparer.Ordinal);
        int IndexOf(State s)
        {
            if (!index.TryGetValue(s.Text, out int i)) { i = states.Count; states.Add(s); index[s.Text] = i; }
            return i;
        }
        if (airFirst) IndexOf(Parse(Air));
        var map = new int[palette.Length];
        for (int i = 0; i < palette.Length; i++) map[i] = IndexOf(Parse(palette[i]));
        return (states, map);
    }

    static NbtCompound Vec(int x, int y, int z) => new NbtCompound().Put("x", x).Put("y", y).Put("z", z);

    static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // ------------------------------------------------------------------ Sponge schematic v2 (.schem)

    /// <summary>Laid out as WorldEdit 7.2 and 7.3 read it (and FAWE and Axiom): one varint per cell, x fastest, then z, then y.</summary>
    static byte[] Sponge(Blocks b)
    {
        var (states, map) = Normalise(b.Palette, airFirst: true);
        int sx = b.Size[0], sy = b.Size[1], sz = b.Size[2];
        long volume = (long)sx * sy * sz;

        // the blocks in cell order; every cell between them is air (palette 0)
        int n = b.Cells.Length / 4;
        var at = new long[n];
        var value = new int[n];
        for (int i = 0; i < n; i++)
        {
            int x = b.Cells[i * 4], y = b.Cells[i * 4 + 1], z = b.Cells[i * 4 + 2];
            at[i] = x + (long)z * sx + (long)y * sx * sz;
            value[i] = map[b.Cells[i * 4 + 3]];
        }
        Array.Sort(at, value);
        var data = new MemoryStream((int)Math.Min(volume + 64, int.MaxValue));
        int next = 0;
        for (long cell = 0; cell < volume; cell++)
        {
            int v = 0;
            while (next < n && at[next] == cell) v = value[next++]; // a repeated cell keeps the last block
            for (uint u = (uint)v; ; u >>= 7)
            {
                if (u < 0x80) { data.WriteByte((byte)u); break; }
                data.WriteByte((byte)(u & 0x7F | 0x80));
            }
        }

        var palette = new NbtCompound();
        for (int i = 0; i < states.Count; i++) palette.Put(states[i].Text, i);
        var root = new NbtCompound()
            .Put("Version", 2)
            .Put("DataVersion", b.DataVersion)
            .Put("Metadata", new NbtCompound()
                .Put("Name", b.Name)
                .Put("Author", b.Author)
                .Put("Date", Now())
                // //paste puts the box's low corner here, counted from the player
                .Put("WEOffsetX", b.Offset[0]).Put("WEOffsetY", b.Offset[1]).Put("WEOffsetZ", b.Offset[2]))
            .Put("Width", unchecked((short)sx))
            .Put("Height", unchecked((short)sy))
            .Put("Length", unchecked((short)sz))
            .Put("Offset", new[] { 0, 0, 0 })
            .Put("PaletteMax", states.Count)
            .Put("Palette", palette)
            .Put("BlockData", data.ToArray())
            .Put("BlockEntities", NbtList.Empty());
        return Nbt.Gzip("Schematic", root);
    }

    // ------------------------------------------------------------------ Litematica (.litematic)

    /// <summary>
    /// Version 7 / sub-version 1, as Litematica for Minecraft 26.3 writes it: one region, a palette with air
    /// first, and the cells packed into longs with no padding (an entry may run over into the next long).
    /// </summary>
    static byte[] Litematic(Blocks b)
    {
        var (states, map) = Normalise(b.Palette, airFirst: true);
        int sx = b.Size[0], sy = b.Size[1], sz = b.Size[2];
        long volume = (long)sx * sy * sz;
        int bits = Math.Max(2, 32 - System.Numerics.BitOperations.LeadingZeroCount((uint)(states.Count - 1)));
        var packed = new ulong[(volume * bits + 63) / 64];
        ulong mask = (1UL << bits) - 1;
        int blocks = 0;
        var seen = new HashSet<long>();
        for (int i = 0; i < b.Cells.Length; i += 4)
        {
            long index = (long)b.Cells[i + 1] * sx * sz + (long)b.Cells[i + 2] * sx + b.Cells[i];
            ulong v = (ulong)map[b.Cells[i + 3]];
            if (seen.Add(index) && v != 0) blocks++;
            long start = index * bits;
            int word = (int)(start >> 6), end = (int)(((index + 1) * bits - 1) >> 6), offset = (int)(start & 63);
            packed[word] = packed[word] & ~(mask << offset) | (v & mask) << offset;
            if (word != end)
            {
                int done = 64 - offset, rest = bits - done;
                packed[end] = packed[end] >> rest << rest | (v & mask) >> done;
            }
        }

        long now = Now();
        string region = string.IsNullOrWhiteSpace(b.Name) ? "Main" : b.Name;
        var meta = new NbtCompound()
            .Put("Name", b.Name)
            .Put("Author", b.Author)
            .Put("Description", "Made with MineBuild Studio")
            .Put("RegionCount", 1)
            .Put("TotalVolume", (int)volume)
            .Put("TotalBlocks", blocks)
            .Put("TimeCreated", now)
            .Put("TimeModified", now)
            .Put("EnclosingSize", Vec(sx, sy, sz));
        if (b.Preview is { Length: > 0 } pic && (int)Math.Sqrt(pic.Length) is var side && side * side == pic.Length)
            meta.Put("PreviewImageData", pic);

        var regionTag = new NbtCompound()
            .Put("Position", Vec(0, 0, 0))
            .Put("Size", Vec(sx, sy, sz))
            .Put("BlockStatePalette", NbtList.OfCompounds(states.Select(s => s.Tag()).ToList()))
            .Put("BlockStates", Array.ConvertAll(packed, u => unchecked((long)u)))
            .Put("TileEntities", NbtList.Empty())
            .Put("Entities", NbtList.Empty())
            .Put("PendingBlockTicks", NbtList.Empty())
            .Put("PendingFluidTicks", NbtList.Empty());
        var root = new NbtCompound()
            .Put("MinecraftDataVersion", b.DataVersion)
            .Put("Version", 7)
            .Put("SubVersion", 1)
            .Put("Metadata", meta)
            .Put("Regions", new NbtCompound().Put(region, regionTag));
        return Nbt.Gzip("", root);
    }

    // ------------------------------------------------------------------ structure file (.nbt)

    /// <summary>
    /// The game's structure template. Only the blocks are listed, so empty cells keep whatever is there
    /// when it is placed (like structure void).
    /// </summary>
    static byte[] Structure(Blocks b)
    {
        var (states, map) = Normalise(b.Palette, airFirst: false);
        int n = b.Cells.Length / 4;
        // one entry per cell (the last block wins), bottom layer first
        var last = new Dictionary<long, int>(n);
        int sx = b.Size[0], sz = b.Size[2];
        for (int i = 0; i < n; i++)
            last[(long)b.Cells[i * 4 + 1] * sx * sz + (long)b.Cells[i * 4 + 2] * sx + b.Cells[i * 4]] = i;
        var order = last.OrderBy(kv => kv.Key).Select(kv => kv.Value).ToArray();
        IEnumerable<object> Entries()
        {
            foreach (int i in order)
                yield return new NbtCompound()
                    .Put("pos", NbtList.OfInts(b.Cells[i * 4], b.Cells[i * 4 + 1], b.Cells[i * 4 + 2]))
                    .Put("state", map[b.Cells[i * 4 + 3]]);
        }
        var root = new NbtCompound()
            .Put("DataVersion", b.DataVersion)
            .Put("size", NbtList.OfInts(b.Size[0], b.Size[1], b.Size[2]))
            .Put("palette", NbtList.OfCompounds(states.Select(s => s.Tag()).ToList()))
            .Put("blocks", new NbtList(10, order.Length, Entries()))
            .Put("entities", NbtList.Empty());
        return Nbt.Gzip("", root);
    }
}
