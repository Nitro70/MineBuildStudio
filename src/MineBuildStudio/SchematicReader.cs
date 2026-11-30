namespace MineBuildStudio;

/// <summary>
/// Opens schematic files made by other tools: Sponge schematics v1 to v3 (.schem: WorldEdit, FAWE,
/// Axiom), Litematica (.litematic, every region) and the game's structure files (.nbt). Only blocks come
/// through; what is inside them (chest items, sign text) and entities are counted and left out.
/// </summary>
public static class SchematicReader
{
    /// <summary>
    /// The blocks of a file. <c>Cells</c> holds x, y, z and a <c>Palette</c> index per block, counted from the
    /// box's low corner. <c>Offset</c> is where that corner goes from the player, when the file says.
    /// </summary>
    public sealed record Result(string Format, string Name, int[] Size, int[]? Offset, List<string> Palette, List<int> Cells,
        int BlockEntities, int Entities, int? DataVersion);

    public const int MaxBlocks = 5_000_000;
    const long MaxVolume = 400_000_000;
    /// <summary>The longest side; the editor covers 65,000 blocks each way from the player.</summary>
    const int MaxSide = 40_000;
    const int WorldEdge = 30_000_000;

    static readonly HashSet<string> Nothing = new(StringComparer.Ordinal)
    {
        "minecraft:air", "minecraft:cave_air", "minecraft:void_air", "minecraft:structure_void",
    };

    public static Result Read(byte[] file, string fileName)
    {
        try { return ReadAny(file, fileName); }
        catch (Exception ex) when (ex is NullReferenceException or InvalidCastException or ArithmeticException or IndexOutOfRangeException
                                      or ArgumentException or KeyNotFoundException or FormatException)
        {
            throw new InvalidDataException("That schematic is damaged or is not one the app knows" + (ex is ArgumentException ? ": " + ex.Message : "."), ex);
        }
    }

    static Result ReadAny(byte[] file, string fileName)
    {
        var root = NbtReader.Read(file, out _);
        string name = NameFrom(fileName);
        if (root.Compound("Schematic") is { } v3 && v3.Has("Blocks")) return SpongeV3(v3, name);
        if (root.Has("Regions") && root.Has("Version")) return Litematica(root, name);
        if (root.Has("blocks") && root.Has("size")) return Structure(root, name);
        if (root.Has("BlockData") && root.Has("Palette")) return SpongeV2(root, name);
        if (root.Has("Blocks") && root.Has("Materials"))
            throw new InvalidDataException("That is an old MCEdit .schematic from before Minecraft 1.13, which stores blocks as numbers. " +
                "Load it with WorldEdit (//schem load) and save it again (//schem save) to get a .schem this app can open.");
        throw new InvalidDataException("That file is not a schematic the app knows. It opens .schem (WorldEdit), .litematic (Litematica) and .nbt (structure files).");
    }

    static string NameFrom(string fileName)
    {
        var n = Path.GetFileName(fileName ?? "");
        foreach (var ext in new[] { ".schematic", ".schem", ".litematic", ".nbt" })
            if (n.EndsWith(ext, StringComparison.OrdinalIgnoreCase)) { n = n[..^ext.Length]; break; }
        return string.IsNullOrWhiteSpace(n) ? "Opened schematic" : n.Trim();
    }

    // ------------------------------------------------------------------ shared

    /// <summary>Collects blocks: palette text to index, empty blocks dropped.</summary>
    sealed class Builder
    {
        public readonly List<string> Palette = [];
        public readonly List<int> Cells = [];
        readonly Dictionary<string, int> _index = new(StringComparer.Ordinal);

        /// <summary>The palette index for a block, or -1 for air and structure void.</summary>
        public int IndexOf(string text)
        {
            if (_index.TryGetValue(text, out int i)) return i;
            var state = Schematics.Parse(text);
            i = Nothing.Contains(state.Name) ? -1 : Palette.Count;
            if (i >= 0) Palette.Add(state.Text);
            _index[text] = i;
            return i;
        }

        public void Add(int x, int y, int z, int p)
        {
            if (p < 0) return;
            if (Cells.Count / 4 >= MaxBlocks) throw new InvalidDataException($"That schematic has more than {MaxBlocks:N0} blocks, more than the editor holds.");
            Cells.Add(x); Cells.Add(y); Cells.Add(z); Cells.Add(p);
        }
    }

    static string StateText(NbtCompound tag)
    {
        var name = tag.Text("Name") ?? throw new InvalidDataException("A block in the palette has no name.");
        var props = new SortedDictionary<string, string>(StringComparer.Ordinal);
        if (tag.Compound("Properties") is { } p)
            foreach (var (k, v) in p) props[k] = v?.ToString() ?? "";
        return Schematics.Parse(props.Count == 0 ? name : $"{name}[{string.Join(',', props.Select(kv => kv.Key + "=" + kv.Value))}]").Text;
    }

    static int Dim(NbtCompound c, string name)
    {
        long v = c.Number(name) ?? throw new InvalidDataException($"The schematic has no {name}.");
        int d = (int)(v & 0xFFFF); // stored as a short, read unsigned
        CheckSide(d);
        return d;
    }

    static void CheckSide(long side)
    {
        if (side < 1) throw new InvalidDataException("The schematic is empty.");
        if (side > MaxSide) throw new InvalidDataException($"That schematic is {side:N0} blocks along one side; the app opens up to {MaxSide:N0}.");
    }

    static void CheckVolume(long volume)
    {
        if (volume <= 0) throw new InvalidDataException("The schematic is empty.");
        if (volume > MaxVolume) throw new InvalidDataException($"That schematic's box is {volume:N0} cells, more than the app opens ({MaxVolume:N0}).");
    }

    static int Length(NbtList? list) => list?.Count ?? 0;

    // ------------------------------------------------------------------ Sponge (.schem)

    /// <summary>Version 1 and 2: the palette and the block data sit at the top.</summary>
    static Result SpongeV2(NbtCompound s, string name)
    {
        int w = Dim(s, "Width"), h = Dim(s, "Height"), l = Dim(s, "Length");
        int[]? offset = null;
        // WorldEdit keeps "where the box sits from the player" here; the top-level Offset is the world position
        if (s.Compound("Metadata") is { } meta && meta.Number("WEOffsetX") is { } ox && meta.Number("WEOffsetY") is { } oy && meta.Number("WEOffsetZ") is { } oz)
            offset = [(int)ox, (int)oy, (int)oz];
        var b = new Builder();
        DecodeSponge(b, s.Compound("Palette") ?? throw new InvalidDataException("The schematic has no block palette."), s.Get("BlockData") as byte[], w, h, l);
        int version = (int)(s.Number("Version") ?? 1);
        return new Result($"WorldEdit schematic (Sponge v{version})", name, [w, h, l], offset, b.Palette, b.Cells,
            Length(s.List("BlockEntities")) + Length(s.List("TileEntities")), Length(s.List("Entities")), (int?)s.Number("DataVersion"));
    }

    /// <summary>Version 3: everything inside "Schematic", the blocks inside "Blocks".</summary>
    static Result SpongeV3(NbtCompound s, string name)
    {
        int w = Dim(s, "Width"), h = Dim(s, "Height"), l = Dim(s, "Length");
        var blocks = s.Compound("Blocks") ?? throw new InvalidDataException("The schematic has no blocks.");
        var palette = blocks.Compound("Palette") ?? throw new InvalidDataException("The schematic has no block palette.");
        var b = new Builder();
        DecodeSponge(b, palette, blocks.Get("Data") as byte[], w, h, l);
        // in version 3 Offset is the box's low corner minus where the player stood
        int[]? offset = s.Get("Offset") is int[] { Length: 3 } o ? o : null;
        return new Result("WorldEdit schematic (Sponge v3)", name, [w, h, l], offset, b.Palette, b.Cells,
            Length(blocks.List("BlockEntities")), Length(s.List("Entities")), (int?)s.Number("DataVersion"));
    }

    /// <summary>One varint palette index per cell, x fastest, then z, then y.</summary>
    static void DecodeSponge(Builder b, NbtCompound palette, byte[]? data, int w, int h, int l)
    {
        if (data == null) throw new InvalidDataException("The schematic has no block data.");
        long volume = (long)w * h * l;
        CheckVolume(volume);
        var byId = new Dictionary<int, int>();
        foreach (var (text, id) in palette)
            if (id is int i) byId[i] = b.IndexOf(text);
        int p = 0;
        for (long cell = 0; cell < volume; cell++)
        {
            int v = 0, shift = 0;
            while (true)
            {
                if (p >= data.Length) throw new InvalidDataException("The schematic's block data is shorter than its size says.");
                byte x = data[p++];
                v |= (x & 0x7F) << shift;
                if (x < 0x80) break;
                shift += 7;
                if (shift > 28) throw new InvalidDataException("The schematic's block data is damaged.");
            }
            if (!byId.TryGetValue(v, out int idx)) throw new InvalidDataException("The schematic uses a block that is not in its palette.");
            if (idx < 0) continue;
            int xz = (int)(cell % ((long)w * l));
            b.Add(xz % w, (int)(cell / ((long)w * l)), xz / w, idx);
        }
    }

    // ------------------------------------------------------------------ Litematica (.litematic)

    static Result Litematica(NbtCompound root, string name)
    {
        var regions = root.Compound("Regions") ?? throw new InvalidDataException("The schematic has no regions.");
        if (root.Compound("Metadata")?.Text("Name") is { Length: > 0 } metaName) name = metaName.Trim();
        // every region at its place in the schematic, then the whole thing moved to start at 0
        var cells = new List<(int X, int Y, int Z, int P)>();
        var b = new Builder();
        int blockEntities = 0, entities = 0;
        int[] min = [int.MaxValue, int.MaxValue, int.MaxValue], max = [int.MinValue, int.MinValue, int.MinValue];
        foreach (var (_, value) in regions)
        {
            if (value is not NbtCompound reg) continue;
            var pos = reg.Compound("Position") ?? throw new InvalidDataException("A region has no position.");
            var size = reg.Compound("Size") ?? throw new InvalidDataException("A region has no size.");
            int[] p = [(int)(pos.Number("x") ?? 0), (int)(pos.Number("y") ?? 0), (int)(pos.Number("z") ?? 0)];
            int[] s = [(int)(size.Number("x") ?? 0), (int)(size.Number("y") ?? 0), (int)(size.Number("z") ?? 0)];
            // a negative size runs the other way from the position
            int[] lo = new int[3], dim = new int[3];
            for (int i = 0; i < 3; i++)
            {
                if (Math.Abs((long)p[i]) > WorldEdge) throw new InvalidDataException("A region sits outside any Minecraft world.");
                CheckSide(Math.Abs((long)s[i]));
                dim[i] = Math.Abs(s[i]);
                lo[i] = s[i] < 0 ? p[i] + s[i] + 1 : p[i];
            }
            for (int i = 0; i < 3; i++) { min[i] = Math.Min(min[i], lo[i]); max[i] = Math.Max(max[i], lo[i] + dim[i] - 1); }
            blockEntities += Length(reg.List("TileEntities"));
            entities += Length(reg.List("Entities"));
            var paletteTags = reg.List("BlockStatePalette")?.All ?? [];
            if (paletteTags.Count == 0 || reg.Get("BlockStates") is not long[] packed) continue;
            var map = paletteTags.Select(t => t is NbtCompound c ? b.IndexOf(StateText(c)) : -1).ToArray();
            long volume = (long)dim[0] * dim[1] * dim[2];
            CheckVolume(volume);
            int bits = Math.Max(2, 32 - System.Numerics.BitOperations.LeadingZeroCount((uint)(map.Length - 1)));
            if (packed.LongLength * 64 < volume * bits) throw new InvalidDataException("A region's block data is shorter than its size says.");
            ulong mask = (1UL << bits) - 1;
            long layer = (long)dim[0] * dim[2];
            for (long index = 0; index < volume; index++)
            {
                long start = index * bits;
                int word = (int)(start >> 6), end = (int)(((index + 1) * bits - 1) >> 6), off = (int)(start & 63);
                ulong v = (ulong)packed[word] >> off;
                if (word != end) v |= (ulong)packed[end] << (64 - off);
                int id = (int)(v & mask);
                if (id >= map.Length) throw new InvalidDataException("A region uses a block that is not in its palette.");
                if (map[id] < 0) continue;
                int y = (int)(index / layer), rest = (int)(index % layer);
                cells.Add((lo[0] + rest % dim[0], lo[1] + y, lo[2] + rest / dim[0], map[id]));
                if (cells.Count > MaxBlocks) throw new InvalidDataException($"That schematic has more than {MaxBlocks:N0} blocks, more than the editor holds.");
            }
        }
        if (min[0] == int.MaxValue) throw new InvalidDataException("The schematic has no regions with blocks.");
        for (int i = 0; i < 3; i++) CheckSide((long)max[i] - min[i] + 1);
        foreach (var c in cells) b.Add(c.X - min[0], c.Y - min[1], c.Z - min[2], c.P);
        int version = (int)(root.Number("Version") ?? 0);
        return new Result($"Litematica schematic (version {version})", name, [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1], null,
            b.Palette, b.Cells, blockEntities, entities, (int?)root.Number("MinecraftDataVersion"));
    }

    // ------------------------------------------------------------------ structure file (.nbt)

    static Result Structure(NbtCompound root, string name)
    {
        var size = root.List("size")?.All.Select(v => Convert.ToInt32(v)).ToArray();
        if (size is not { Length: 3 }) throw new InvalidDataException("The structure file has no size.");
        foreach (int side in size) CheckSide(side);
        CheckVolume((long)size[0] * size[1] * size[2]);
        // structures with random looks (shipwrecks) keep several palettes; the first is the normal one
        var paletteTags = root.List("palette")?.All
            ?? (root.List("palettes")?.All.FirstOrDefault() as NbtList)?.All
            ?? throw new InvalidDataException("The structure file has no block palette.");
        var b = new Builder();
        var map = paletteTags.Select(t => t is NbtCompound c ? b.IndexOf(StateText(c)) : -1).ToArray();
        int blockEntities = 0;
        foreach (var o in (root.List("blocks") ?? throw new InvalidDataException("The structure file has no blocks.")).All)
        {
            if (o is not NbtCompound blk || blk.List("pos")?.All is not { Count: 3 } pos || blk.Number("state") is not { } st) continue;
            if (st < 0 || st >= map.Length) throw new InvalidDataException("The structure uses a block that is not in its palette.");
            if (blk.Has("nbt")) blockEntities++;
            int x = Convert.ToInt32(pos[0]), y = Convert.ToInt32(pos[1]), z = Convert.ToInt32(pos[2]);
            if ((uint)x >= (uint)size[0] || (uint)y >= (uint)size[1] || (uint)z >= (uint)size[2]) continue;
            b.Add(x, y, z, map[st]);
        }
        return new Result("Structure file", name, size, null, b.Palette, b.Cells, blockEntities, Length(root.List("entities")), (int?)root.Number("DataVersion"));
    }
}
