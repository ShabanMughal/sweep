// Fast multi-threaded directory scanner for Sweep.
// Built with the C# compiler that ships with Windows (.NET Framework 4.x), so C# 5 only.
// It reads sizes straight from FindFirstFileEx results (no per-file stat) and never follows
// junctions or symlinks.
//
// Modes:
//   tree <root>                 -> one line per folder: id \t parent \t bytes \t files \t flags \t name
//                                  (bytes/files include everything below; flags 1=denied 2=link)
//   large <root> <minBytes> <skipNamesCsv>
//                               -> one line per big file: bytes \t mtimeMs \t path
//   sums                        -> reads targets from stdin, one per line: dir \t recursive(0/1) \t minAgeSec \t regex|*
//                                  writes one line per target: bytes \t files \t exists(0/1) \t denied(0/1)
//   files                       -> like sums but prints every matching file: index \t bytes \t path
// Progress goes to stderr as: P \t files \t bytes \t folders
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class FastScan
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 4)]
    struct FindData
    {
        public uint Attr;
        public long Created;
        public long Accessed;
        public long Written;
        public uint SizeHigh;
        public uint SizeLow;
        public uint Reserved0;
        public uint Reserved1;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string AltName;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr FindFirstFileExW(string name, int infoLevel, out FindData data, int searchOp, IntPtr filter, int flags);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool FindNextFileW(IntPtr h, out FindData data);
    [DllImport("kernel32.dll")]
    static extern bool FindClose(IntPtr h);

    const uint DIR = 0x10, REPARSE = 0x400;
    const long EPOCH_FT = 116444736000000000L;

    struct Entry { public string Name; public uint Attr; public long Size; public long Written; }

    static string Long(string p)
    {
        if (p.StartsWith(@"\\?\")) return p;
        if (p.StartsWith(@"\\")) return @"\\?\UNC\" + p.Substring(2);
        return @"\\?\" + p;
    }

    static string Join(string dir, string name)
    {
        return dir.EndsWith("\\") ? dir + name : dir + "\\" + name;
    }

    // Returns 0 on success, otherwise the Win32 error (5 = access denied).
    static int List(string dir, List<Entry> outList)
    {
        FindData d;
        string pattern = Long(dir.EndsWith("\\") ? dir + "*" : dir + "\\*");
        IntPtr h = FindFirstFileExW(pattern, 1 /*Basic*/, out d, 0, IntPtr.Zero, 2 /*LargeFetch*/);
        if (h == new IntPtr(-1)) return Marshal.GetLastWin32Error();
        try
        {
            do
            {
                if (d.Name == "." || d.Name == "..") continue;
                Entry e;
                e.Name = d.Name; e.Attr = d.Attr; e.Written = d.Written;
                e.Size = ((long)d.SizeHigh << 32) | d.SizeLow;
                outList.Add(e);
            } while (FindNextFileW(h, out d));
        }
        finally { FindClose(h); }
        return 0;
    }

    // ---------- generic parallel walk ----------
    class Item { public string Path; public int Id; }
    delegate List<Item> DirFn(Item item, List<Entry> entries, int err);

    static long progFiles, progBytes, progDirs;

    static void Walk(IEnumerable<Item> roots, DirFn fn)
    {
        var work = new ConcurrentStack<Item>();
        int pending = 0;
        foreach (var r in roots) { work.Push(r); pending++; }
        if (pending == 0) return;
        int threads = Math.Max(4, Math.Min(32, Environment.ProcessorCount * 2));
        var ts = new Thread[threads];
        for (int t = 0; t < threads; t++)
        {
            ts[t] = new Thread(() =>
            {
                var buf = new List<Entry>(256);
                while (true)
                {
                    Item it;
                    if (work.TryPop(out it))
                    {
                        buf.Clear();
                        int err = List(it.Path, buf);
                        List<Item> subs = fn(it, buf, err);
                        Interlocked.Increment(ref progDirs);
                        if (subs != null && subs.Count > 0)
                        {
                            Interlocked.Add(ref pending, subs.Count);
                            work.PushRange(subs.ToArray());
                        }
                        if (Interlocked.Decrement(ref pending) == 0) return;
                    }
                    else
                    {
                        if (Thread.VolatileRead(ref pending) == 0) return;
                        Thread.Sleep(1);
                    }
                }
            });
            ts[t].IsBackground = true;
            ts[t].Start();
        }
        foreach (var t in ts) t.Join();
    }

    static Timer StartProgress()
    {
        var err = Console.Error;
        return new Timer(_ =>
        {
            lock (err) err.WriteLine("P\t" + Interlocked.Read(ref progFiles) + "\t" + Interlocked.Read(ref progBytes) + "\t" + Interlocked.Read(ref progDirs));
        }, null, 150, 150);
    }

    static void StopProgress(Timer t)
    {
        t.Dispose();
        lock (Console.Error) Console.Error.WriteLine("P\t" + Interlocked.Read(ref progFiles) + "\t" + Interlocked.Read(ref progBytes) + "\t" + Interlocked.Read(ref progDirs));
    }

    static StreamWriter Out()
    {
        var s = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false), 1 << 16);
        s.NewLine = "\n";
        return s;
    }

    // ---------- tree ----------
    class Node { public int Parent; public string Name; public long Bytes; public long Files; public int Flags; }

    static void Tree(string root)
    {
        var nodes = new List<Node>();
        var lk = new object();
        nodes.Add(new Node { Parent = -1, Name = root });
        var timer = StartProgress();
        Walk(new[] { new Item { Path = root, Id = 0 } }, (it, entries, err) =>
        {
            long bytes = 0, files = 0;
            var subs = new List<Item>();
            var subNames = new List<string>();
            var subFlags = new List<int>();
            foreach (var e in entries)
            {
                if ((e.Attr & DIR) != 0) { subNames.Add(e.Name); subFlags.Add((e.Attr & REPARSE) != 0 ? 2 : 0); }
                else { bytes += e.Size; files++; }
            }
            Interlocked.Add(ref progFiles, files);
            Interlocked.Add(ref progBytes, bytes);
            lock (lk)
            {
                Node n = nodes[it.Id];
                n.Bytes = bytes; n.Files = files;
                if (err != 0) n.Flags |= 1;
                for (int i = 0; i < subNames.Count; i++)
                {
                    int id = nodes.Count;
                    nodes.Add(new Node { Parent = it.Id, Name = subNames[i], Flags = subFlags[i] });
                    if (subFlags[i] == 0) subs.Add(new Item { Path = Join(it.Path, subNames[i]), Id = id });
                }
            }
            return subs;
        });
        StopProgress(timer);
        // children always get a larger id than their parent, so one backward pass totals everything
        for (int i = nodes.Count - 1; i > 0; i--)
        {
            Node p = nodes[nodes[i].Parent];
            p.Bytes += nodes[i].Bytes; p.Files += nodes[i].Files;
        }
        using (var o = Out())
            for (int i = 0; i < nodes.Count; i++)
            {
                Node n = nodes[i];
                o.Write(i); o.Write('\t'); o.Write(n.Parent); o.Write('\t'); o.Write(n.Bytes); o.Write('\t');
                o.Write(n.Files); o.Write('\t'); o.Write(n.Flags); o.Write('\t'); o.WriteLine(n.Name);
            }
    }

    // ---------- large ----------
    static void Large(string root, long min, string skipCsv)
    {
        var skip = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var s in skipCsv.Split(',')) if (s.Length > 0) skip.Add(s);
        var o = Out();
        var lk = new object();
        var timer = StartProgress();
        Walk(new[] { new Item { Path = root } }, (it, entries, err) =>
        {
            var subs = new List<Item>();
            long bytes = 0, files = 0;
            foreach (var e in entries)
            {
                if ((e.Attr & DIR) != 0)
                {
                    if ((e.Attr & REPARSE) == 0 && !skip.Contains(e.Name)) subs.Add(new Item { Path = Join(it.Path, e.Name) });
                    continue;
                }
                files++; bytes += e.Size;
                if (e.Size >= min && !skip.Contains(e.Name))
                {
                    string line = e.Size + "\t" + ((e.Written - EPOCH_FT) / 10000) + "\t" + Join(it.Path, e.Name);
                    lock (lk) o.WriteLine(line);
                }
            }
            Interlocked.Add(ref progFiles, files);
            Interlocked.Add(ref progBytes, bytes);
            return subs;
        });
        StopProgress(timer);
        o.Flush();
    }

    // ---------- sums / files ----------
    static void Sums(bool listFiles)
    {
        var targets = new List<string[]>();
        string line;
        while ((line = Console.In.ReadLine()) != null) if (line.Length > 0) targets.Add(line.Split('\t'));
        var bytes = new long[targets.Count];
        var files = new long[targets.Count];
        var exists = new bool[targets.Count];
        var denied = new bool[targets.Count];
        long now = DateTime.UtcNow.ToFileTimeUtc();
        var o = Out();
        var lk = new object();
        var roots = new List<Item>();
        var recursive = new bool[targets.Count];
        var minAge = new long[targets.Count];
        var match = new Regex[targets.Count];
        for (int i = 0; i < targets.Count; i++)
        {
            recursive[i] = targets[i][1] == "1";
            minAge[i] = long.Parse(targets[i][2]) * 10000000L;
            match[i] = targets[i][3] == "*" ? null : new Regex(targets[i][3], RegexOptions.IgnoreCase);
            roots.Add(new Item { Path = targets[i][0], Id = -1 - i }); // negative id marks a target root
        }
        // Items carry the target index; roots use a negative id so "exists"/"denied" are set only for them.
        Walk(roots, (it, entries, err) =>
        {
            bool isRoot = it.Id < 0;
            int t = isRoot ? -1 - it.Id : it.Id;
            if (isRoot)
            {
                if (err == 0) exists[t] = true;
                else if (err == 5) { exists[t] = true; denied[t] = true; }
            }
            if (err != 0) return null;
            var subs = new List<Item>();
            long b = 0, f = 0;
            foreach (var e in entries)
            {
                if ((e.Attr & DIR) != 0)
                {
                    if (recursive[t] && (e.Attr & REPARSE) == 0) subs.Add(new Item { Path = Join(it.Path, e.Name), Id = t });
                    continue;
                }
                if ((e.Attr & REPARSE) != 0) continue;
                if (match[t] != null && !match[t].IsMatch(e.Name)) continue;
                if (minAge[t] > 0 && now - e.Written < minAge[t]) continue;
                b += e.Size; f++;
                if (listFiles)
                {
                    string ln = t + "\t" + e.Size + "\t" + Join(it.Path, e.Name);
                    lock (lk) o.WriteLine(ln);
                }
            }
            Interlocked.Add(ref bytes[t], b);
            Interlocked.Add(ref files[t], f);
            return subs;
        });
        if (!listFiles)
            for (int i = 0; i < targets.Count; i++)
                o.WriteLine(bytes[i] + "\t" + files[i] + "\t" + (exists[i] ? 1 : 0) + "\t" + (denied[i] ? 1 : 0));
        o.Flush();
    }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length >= 2 && args[0] == "tree") Tree(args[1]);
            else if (args.Length >= 3 && args[0] == "large") Large(args[1], long.Parse(args[2]), args.Length > 3 ? args[3] : "");
            else if (args.Length >= 1 && args[0] == "sums") Sums(false);
            else if (args.Length >= 1 && args[0] == "files") Sums(true);
            else { Console.Error.WriteLine("usage: fastscan tree|large|sums|files ..."); return 2; }
            return 0;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("E\t" + e.Message);
            return 1;
        }
    }
}
