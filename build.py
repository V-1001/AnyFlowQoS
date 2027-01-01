"""Produce an offline OpenWrt x86-64 installer from pinned nDPI and the local source."""
import argparse, calendar, hashlib, io, json, os, re, subprocess, tarfile, tempfile, zipfile
from pathlib import Path

BASE = Path(__file__).resolve().parent
SHA = "e5728ce844084ee0cbcda56ec18659c7c3841b065157a66ecfd11fbca4323d0d"
VERSION = "0.9.65-rc7"
DPI = "usr/lib/anyflowqos/dpi/"
def digest(data):
    return hashlib.sha256(data).hexdigest()

def headers(z, work):
    if digest(z.read_bytes()) != SHA:
        raise ValueError("Expected the exact nDPI 6.0 upstream source archive")
    with zipfile.ZipFile(z) as arc:
        epoch = calendar.timegm(arc.infolist()[0].date_time)
        for info in arc.infolist():
            name = re.fullmatch(r'nDPI-6\.0/(src/(?:include|lib)/[a-zA-Z0-9._/+\-]+)', info.filename)
            if not name or info.is_dir():
                continue
            f = work / name[1]
            if not f.resolve().is_relative_to(work):
                raise ValueError("Invalid source path")
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(arc.read(info))
    inc = work / 'src/include'
    template = (inc / 'ndpi_define.h.in').read_text(encoding='utf8')
    for key, val in dict(NDPI_MAJOR=6, NDPI_MINOR=0, NDPI_PATCH=0, NDPI_API_VERSION=epoch%65536).items():
        template = template.replace('@'+key+'@', str(val))
    (inc/'ndpi_define.h').write_bytes(template.encode())
    config = """#define NDPI_GIT_RELEASE "6.0.0"
#define NDPI_GIT_DATE "2026-08-28"
#define NDPI_MAJOR_RELEASE "6"
#define NDPI_MINOR_RELEASE "0"
#define NDPI_PATCH_LEVEL "0"
#define PACKAGE_VERSION "6.0.0"
#define HAVE_PTHREAD_SETAFFINITY_NP 1
"""
    config += ''.join('#define HAVE_'+hdr.upper()+'_H 1\n' for hdr in
                      ('netinet_in','stdint','stdlib','string','unistd','math','float'))
    (inc/'ndpi_config.h').write_bytes(config.encode())
def readers(work, zig, pcap):
    native = BASE/'native'
    files = {}
    for name in ('adaptive/nflog','adaptive/extra','v6/worker','v6/nflog','discovery64/worker'):
        print('Compiling', name, flush=True)
        target = work/name
        target.parent.mkdir(exist_ok=True)
        adaptive = name.startswith('adaptive')
        nf = name.endswith('nflog')
        sources = native if adaptive else native/'standard'
        flags = ['LAB_COMPARE','PASSIVE_RECYCLE','LAB_POLICY','AFQ_LIVE_LABELS']
        if adaptive or name.startswith('discovery'):
            flags += ['AFQ_DEEP','AFQ_SELECTIVE']
        if adaptive or nf:
            flags += ['LAB_MATRIX_LIFE']
        if adaptive:
            flags += ['AFQ_OPENING_DPI']
        if nf:
            flags += ['ROUTER_NF','NATIVE_LAB']
            if adaptive:
                flags += ['AFQ_NF_BURST','AFQ_NF_FEEDBACK']
        units = ['passive.c','worker.c','native_store.c',native/'brain_ndpi6.c',native/'eyes_pcap.c']
        if nf:
            units.append(native/'forward_nflog.c')
        subprocess.run([zig,'build-exe','-target','x86_64-linux-musl','-dynamic','-O','ReleaseSmall',
                        '-lc','-I',work/'src/include','-I',sources,'-I',native,'-isystem',pcap,
                        '-cflags','-std=gnu11','-Wall','-Wextra','-Werror',
                        '-DAFQ_LAB_USAGE=NDPI_LICENSE_NOT_FOR_PROFIT_LGPL',*['-D'+f for f in flags],
                        '--',*units,'-femit-bin='+str(target)],cwd=sources,check=True)
        files[name] = target.read_bytes()
    return files


def quic(work, zig):
    subprocess.run([zig,'build-lib',BASE/'native/quic.zig','-target','x86_64-linux-musl',
                    '-dynamic','-O','ReleaseSmall','-lc','-fallow-shlib-undefined',
                    '-femit-bin='+str(work/'afqquic.so')],cwd=work,check=True)

def pack(work, dest):
    listing = (BASE/'install-files.txt').read_text(encoding='utf8').splitlines()
    files = {}
    for name in listing:
        path = BASE/name
        if not name.startswith('root/') or not path.resolve().is_relative_to((BASE/'root').resolve()) or path.is_symlink():
            raise ValueError('Invalid file in installer list')
        files[name] = path.read_bytes()
        if path.suffix != '.db':
            files[name] = files[name].replace(b'\r\n',b'\n')
    files['root/usr/lib/ucode/afqquic.so']=(work/'afqquic.so').read_bytes()
    hashes = {}
    for key in ('adaptive/nflog','adaptive/extra','discovery64/worker','v6/worker','v6/nflog'):
        data = (work/key).read_bytes()
        if data[:4]!=b'\x7fELF' or data[18:20]!=b'\x3e\0':
            raise ValueError('Expected Linux x86-64 executable')
        files['root/'+DPI+key] = data
        hashes['/'+DPI+key] = digest(data)
    rpc = 'root/usr/share/rpcd/ucode/anyflowdpi.uc'
    template = files[rpc]
    if template.count(b'__READER_HASHES__')!=1:
        raise ValueError('Invalid hash template')
    files[rpc] = template.replace(b'__READER_HASHES__',json.dumps({'6':hashes},sort_keys=True).encode())
    files['root/usr/share/anyflowqos/version']=(VERSION+'\n').encode()
    files['install.sh']=(BASE/'install.sh').read_bytes().replace(b'\r\n',b'\n')
    files['SHA256SUMS']=''.join(f'{digest(files[name])}  {name}\n' for name in sorted(files)).encode()
    with tarfile.open(dest,'w',format=tarfile.USTAR_FORMAT) as out:
        for name,data in sorted(files.items()):
            if not re.fullmatch(r'[A-Za-z0-9_./+-]+',name) or '..' in name:
                raise ValueError(name)
            t=tarfile.TarInfo('anyflowqos/'+name)
            t.mode=0o755 if name.endswith(('.sh','/anyflowqos-uninstall')) or '/init.d/' in name or data.startswith(b'\x7fELF') else 0o644
            t.size=len(data)
            out.addfile(t,io.BytesIO(data))
    print(VERSION, len(files),'files',digest(dest.read_bytes()),dest.name)

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('ndpi',type=Path)
    ap.add_argument('pcap_headers',type=Path,help='Include directory containing pcap/pcap.h')
    ap.add_argument('--zig',default='zig')
    args=ap.parse_args()
    with tempfile.TemporaryDirectory() as d:
        w=Path(d).resolve()
        headers(args.ndpi,w)
        quic(w,args.zig)
        readers(w,args.zig,args.pcap_headers.resolve())
        pack(w,Path('anyflowqos-'+VERSION+'-x86_64.tar'))

