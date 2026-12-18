"""Dump RT_MANIFEST (24) resources from a PE file.

用法：python scripts/pe_manifest_dump.py <exe> [outdir]

用于诊断链接期 ".rsrc merge failure: multiple non-default manifests"：
把 exe 里所有 RT_MANIFEST 资源按 ID 打印出来并落盘，看清到底嵌了几份、哪份生效。
"""
import struct
import sys
from pathlib import Path


def read_pe(path: Path):
    data = path.read_bytes()
    e_lfanew = struct.unpack_from("<I", data, 0x3C)[0]
    assert data[e_lfanew : e_lfanew + 4] == b"PE\0\0", "not a PE file"
    coff = e_lfanew + 4
    num_sections = struct.unpack_from("<H", data, coff + 2)[0]
    opt_size = struct.unpack_from("<H", data, coff + 16)[0]
    opt = coff + 20
    magic = struct.unpack_from("<H", data, opt)[0]
    dd_off = opt + (112 if magic == 0x20B else 96)
    rsrc_rva, rsrc_size = struct.unpack_from("<II", data, dd_off + 2 * 8)
    sections = []
    sec = opt + opt_size
    for i in range(num_sections):
        base = sec + i * 40
        name = data[base : base + 8].rstrip(b"\0").decode("ascii", "replace")
        vsize, vaddr, rawsize, rawptr = struct.unpack_from("<IIII", data, base + 8)
        sections.append((name, vaddr, vsize, rawptr, rawsize))
    return data, rsrc_rva, rsrc_size, sections


def rva_to_off(rva: int, sections) -> int:
    for _name, vaddr, vsize, rawptr, rawsize in sections:
        if vaddr <= rva < vaddr + max(vsize, rawsize):
            return rawptr + (rva - vaddr)
    raise ValueError(hex(rva))


def walk(data, base, off, depth, path, out, sections):
    n_named, n_id = struct.unpack_from("<HH", data, off + 12)
    for i in range(n_named + n_id):
        entry = off + 16 + i * 8
        name_id, target = struct.unpack_from("<II", data, entry)
        if name_id & 0x80000000:
            sid = f"name@{name_id & 0x7FFFFFFF:#x}"
        else:
            sid = name_id
        if target & 0x80000000:
            walk(data, base, base + (target & 0x7FFFFFFF), depth + 1, path + [sid], out, sections)
        else:
            rva, size, _cp, _res = struct.unpack_from("<IIII", data, base + target)
            # DataEntry.OffsetToData 是 RVA，得换算成文件偏移
            out.append((path + [sid], rva_to_off(rva, sections), size))


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 1
    exe = Path(sys.argv[1])
    outdir = Path(sys.argv[2]) if len(sys.argv) > 2 else exe.parent
    data, rsrc_rva, rsrc_size, sections = read_pe(exe)
    if not rsrc_rva:
        print("no .rsrc section")
        return 0
    base = rva_to_off(rsrc_rva, sections)
    found = []
    walk(data, base, base, 0, [], found, sections)
    manifests = [f for f in found if f[0][:1] == [24]]
    print(f"{exe.name}: {len(found)} resources, {len(manifests)} RT_MANIFEST")
    for n, (path, off, size) in enumerate(manifests):
        blob = data[off : off + size]
        tag = "_".join(str(p) for p in path) + f"_#{n}"
        dest = outdir / f"manifest_{tag}.xml"
        dest.write_bytes(blob)
        text = blob.decode("utf-8", "replace")
        head = " ".join(text.split())[:300]
        print(f"  id={path} size={size} -> {dest.name}")
        print(f"    {head}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())