using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;

namespace MineBuildStudio;

/// <summary>A named-tag compound that keeps the order its entries were added in.</summary>
public sealed class NbtCompound : List<KeyValuePair<string, object>>
{
    public NbtCompound Put(string name, object value) { Add(new(name, value)); return this; }

    public object? Get(string name)
    {
        foreach (var (k, v) in this) if (k == name) return v;
        return null;
    }

    public bool Has(string name) => Get(name) != null;
    public NbtCompound? Compound(string name) => Get(name) as NbtCompound;
    public NbtList? List(string name) => Get(name) as NbtList;
    public string? Text(string name) => Get(name) as string;

    /// <summary>Any whole-number tag (byte, short, int, long) as a long; tools differ in which they write.</summary>
    public long? Number(string name) => Get(name) switch
    {
        sbyte b => b, short s => s, int i => i, long l => l, _ => null,
    };
}

/// <summary>
/// A list tag. <see cref="Type"/> is the element tag id. The items are read once, while the file is
/// written, so a long list can be produced on the fly instead of held in memory.
/// </summary>
public sealed class NbtList(byte type, int count, IEnumerable<object> items)
{
    public byte Type { get; } = type;
    public int Count { get; } = count;
    public IEnumerable<object> Items { get; } = items;
    /// <summary>The items as a list (lists read from a file already are one).</summary>
    public IReadOnlyList<object> All => Items as IReadOnlyList<object> ?? Items.ToList();
    public static NbtList Empty() => new(0, 0, []);
    public static NbtList OfInts(params int[] v) => new(3, v.Length, v.Cast<object>());
    public static NbtList OfCompounds(IReadOnlyCollection<NbtCompound> v) => new(10, v.Count, v);
}

/// <summary>
/// Minecraft's binary NBT, big-endian, gzipped the way schematic and structure files are.
/// Value types: short, int, long, string, byte[], int[], long[], <see cref="NbtList"/>, <see cref="NbtCompound"/>.
/// </summary>
public static class Nbt
{
    public static byte[] Gzip(string rootName, NbtCompound root)
    {
        using var ms = new MemoryStream();
        using (var gz = new GZipStream(ms, CompressionLevel.Optimal, leaveOpen: true))
        using (var buf = new BufferedStream(gz, 1 << 16))
        {
            buf.WriteByte(10);
            WriteString(buf, rootName);
            WritePayload(buf, root);
        }
        return ms.ToArray();
    }

    static byte TypeOf(object v) => v switch
    {
        short => 2, int => 3, long => 4, byte[] => 7, string => 8, NbtList => 9, NbtCompound => 10, int[] => 11, long[] => 12,
        _ => throw new ArgumentException("No NBT tag for " + v.GetType().Name),
    };

    static void WritePayload(Stream s, object v)
    {
        Span<byte> b = stackalloc byte[8];
        switch (v)
        {
            case short x: BinaryPrimitives.WriteInt16BigEndian(b, x); s.Write(b[..2]); break;
            case int x: BinaryPrimitives.WriteInt32BigEndian(b, x); s.Write(b[..4]); break;
            case long x: BinaryPrimitives.WriteInt64BigEndian(b, x); s.Write(b[..8]); break;
            case string x: WriteString(s, x); break;
            case byte[] x: WriteInt(s, x.Length); s.Write(x); break;
            case int[] x:
                WriteInt(s, x.Length);
                foreach (var i in x) { BinaryPrimitives.WriteInt32BigEndian(b, i); s.Write(b[..4]); }
                break;
            case long[] x:
                WriteInt(s, x.Length);
                foreach (var l in x) { BinaryPrimitives.WriteInt64BigEndian(b, l); s.Write(b[..8]); }
                break;
            case NbtList x:
                s.WriteByte(x.Count == 0 ? (byte)0 : x.Type);
                WriteInt(s, x.Count);
                int written = 0;
                foreach (var item in x.Items)
                {
                    if (TypeOf(item) != x.Type) throw new ArgumentException("Mixed types in an NBT list");
                    WritePayload(s, item);
                    written++;
                }
                if (written != x.Count) throw new InvalidOperationException("An NBT list wrote a different number of items than it said");
                break;
            case NbtCompound x:
                foreach (var (name, value) in x)
                {
                    s.WriteByte(TypeOf(value));
                    WriteString(s, name);
                    WritePayload(s, value);
                }
                s.WriteByte(0);
                break;
            default: throw new ArgumentException("No NBT tag for " + v.GetType().Name);
        }
    }

    static void WriteInt(Stream s, int v)
    {
        Span<byte> b = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(b, v);
        s.Write(b);
    }

    /// <summary>Java's "modified UTF-8": a char at a time, NUL as two bytes, no 4-byte forms.</summary>
    static void WriteString(Stream s, string str)
    {
        var bytes = new List<byte>(str.Length);
        foreach (char c in str)
        {
            if (c != 0 && c < 0x80) bytes.Add((byte)c);
            else if (c < 0x800) { bytes.Add((byte)(0xC0 | (c >> 6))); bytes.Add((byte)(0x80 | (c & 0x3F))); }
            else { bytes.Add((byte)(0xE0 | (c >> 12))); bytes.Add((byte)(0x80 | ((c >> 6) & 0x3F))); bytes.Add((byte)(0x80 | (c & 0x3F))); }
        }
        if (bytes.Count > ushort.MaxValue) throw new ArgumentException("A name is too long for the file.");
        s.WriteByte((byte)(bytes.Count >> 8));
        s.WriteByte((byte)bytes.Count);
        s.Write(bytes.ToArray());
    }
}

/// <summary>
/// Reads NBT files: gzipped (schematics, structure files), zlib or plain. Every length is checked
/// against what is left of the file, so a damaged file gives an error instead of a huge allocation.
/// </summary>
public static class NbtReader
{
    /// <summary>The most a file may unpack to.</summary>
    public const int MaxUnpacked = 512 << 20;

    public static NbtCompound Read(byte[] file, out string rootName)
    {
        var r = new Reader(Unpack(file));
        if (r.U8() != 10) throw new InvalidDataException("That file is not in Minecraft's NBT format.");
        rootName = r.Str();
        return r.Compound(0);
    }

    static byte[] Unpack(byte[] file)
    {
        Stream? z = null;
        if (file.Length >= 2 && file[0] == 0x1F && file[1] == 0x8B) z = new GZipStream(new MemoryStream(file), CompressionMode.Decompress);
        else if (file.Length >= 2 && file[0] == 0x78 && (file[0] * 256 + file[1]) % 31 == 0) z = new ZLibStream(new MemoryStream(file), CompressionMode.Decompress);
        if (z == null) return file;
        using (z)
        {
            var output = new MemoryStream();
            var buf = new byte[1 << 16];
            int n;
            try
            {
                while ((n = z.Read(buf, 0, buf.Length)) > 0)
                {
                    output.Write(buf, 0, n);
                    if (output.Length > MaxUnpacked) throw new InvalidDataException("That file unpacks to more than 512 MB, which is more than the app reads.");
                }
            }
            catch (InvalidDataException ex) when (!ex.Message.StartsWith("That file")) { throw new InvalidDataException("The file is damaged (it does not unpack).", ex); }
            return output.ToArray();
        }
    }

    sealed class Reader(byte[] b)
    {
        int _p;

        void Need(long n)
        {
            if (n < 0 || _p + n > b.Length) throw new InvalidDataException("The file ends too early, so it is damaged or not a schematic.");
        }

        public byte U8() { Need(1); return b[_p++]; }
        short I16() { Need(2); var v = BinaryPrimitives.ReadInt16BigEndian(b.AsSpan(_p)); _p += 2; return v; }
        int I32() { Need(4); var v = BinaryPrimitives.ReadInt32BigEndian(b.AsSpan(_p)); _p += 4; return v; }
        long I64() { Need(8); var v = BinaryPrimitives.ReadInt64BigEndian(b.AsSpan(_p)); _p += 8; return v; }

        int Count(int bytesEach)
        {
            int n = I32();
            if (n < 0) throw new InvalidDataException("The file is damaged (a negative length).");
            Need((long)n * bytesEach);
            return n;
        }

        /// <summary>Java's modified UTF-8.</summary>
        public string Str()
        {
            int len = (ushort)I16();
            Need(len);
            var sb = new StringBuilder(len);
            int end = _p + len;
            while (_p < end)
            {
                int c = b[_p++];
                if (c < 0x80) sb.Append((char)c);
                else if ((c & 0xE0) == 0xC0 && _p < end) sb.Append((char)(((c & 0x1F) << 6) | (b[_p++] & 0x3F)));
                else if ((c & 0xF0) == 0xE0 && _p + 1 < end) { sb.Append((char)(((c & 0x0F) << 12) | ((b[_p] & 0x3F) << 6) | (b[_p + 1] & 0x3F))); _p += 2; }
                else sb.Append('?');
            }
            _p = end;
            return sb.ToString();
        }

        object Payload(byte type, int depth)
        {
            if (depth > 512) throw new InvalidDataException("The file nests too deep to be a schematic.");
            switch (type)
            {
                case 1: return (sbyte)U8();
                case 2: return I16();
                case 3: return I32();
                case 4: return I64();
                case 5: return BitConverter.Int32BitsToSingle(I32());
                case 6: return BitConverter.Int64BitsToDouble(I64());
                case 7: { int n = Count(1); var a = b.AsSpan(_p, n).ToArray(); _p += n; return a; }
                case 8: return Str();
                case 9:
                {
                    byte et = U8();
                    int n = Count(et == 0 ? 0 : 1);
                    var items = new List<object>(Math.Min(n, 1 << 16));
                    for (int i = 0; i < n; i++) items.Add(Payload(et, depth + 1));
                    return new NbtList(et, n, items);
                }
                case 10: return Compound(depth + 1);
                case 11: { int n = Count(4); var a = new int[n]; for (int i = 0; i < n; i++) a[i] = I32(); return a; }
                case 12: { int n = Count(8); var a = new long[n]; for (int i = 0; i < n; i++) a[i] = I64(); return a; }
                default: throw new InvalidDataException($"The file has an unknown NBT tag ({type}), so it is damaged or not a schematic.");
            }
        }

        public NbtCompound Compound(int depth)
        {
            var c = new NbtCompound();
            while (true)
            {
                byte t = U8();
                if (t == 0) return c;
                string name = Str();
                c.Put(name, Payload(t, depth));
            }
        }
    }
}
