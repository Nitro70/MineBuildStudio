using System.Buffers.Binary;
using System.IO.Compression;

namespace MineBuildStudio;

/// <summary>A named-tag compound that keeps the order its entries were added in.</summary>
public sealed class NbtCompound : List<KeyValuePair<string, object>>
{
    public NbtCompound Put(string name, object value) { Add(new(name, value)); return this; }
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
