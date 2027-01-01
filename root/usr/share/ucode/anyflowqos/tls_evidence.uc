// Passive TLS metadata only. No packet bytes, certificate names or keys leave this module.
'use strict';
function u16(s,p) { return ord(s,p)*256+ord(s,p+1); }
function u24(s,p) { return ord(s,p)*65536+u16(s,p+1); }
function grease(v) { return (v & 0x0f0f)==0x0a0a && (v>>8)==(v&255); }
// A local, non-cryptographic similarity key. Omit randoms, session IDs,
// hostnames, key shares, padding and GREASE. Preserve offered cipher order.
function mix(v,x) { return (v*65599+x)&0xffffffff; }
export function profile(s,name) {
    let n=length(s), p=35+ord(s,34), v=u16(s,0), count=0;
    if (p+2>n) return null;
    let end=p+2+u16(s,p);
    if (end>=n || end>p+514) return null;
    for (p+=2;p<end;p+=2) {
        let c=u16(s,p);
        if (!grease(c)) { v=mix(v,c); count++; }
    }
    p+=1+ord(s,p)+2;
    let exts=[], algs={}, seen={}, alpn=false;
    while (p<n) {
        if (p+4>n || length(exts)>=96) return null;
        let id=u16(s,p), size=u16(s,p+2);
        p+=4; end=p+size;
        if (end>n || id in seen) return null;
        seen[id]=true;
        if (!grease(id) && id!=21) push(exts,id);
        if (id==16 || id==10 || id==13 || id==43) {
            let z=id==43?1:2;
            if (size<=z || (z==1?ord(s,p):u16(s,p))!=size-z || size>514) return null;
            let a=0;
            if (id==16) {
                alpn=true;
                for (let i=p+2;i<end;) {
                    let len=ord(s,i++);
                    if (!len || i+len>end) return null;
                    a=mix(a,len);
                    for (let j=0;j<len;j++) a=mix(a,ord(s,i++));
                }
            } else {
                if ((size-z)%2) return null;
                for (let i=p+z;i<end;i+=2) if (!grease(u16(s,i))) a=mix(a,u16(s,i));
            }
            algs[id]=a;
        }
        p=end;
    }
    sort(exts,(a,b)=>a-b);
    for (let id in exts) { v=mix(v,id); if (id in algs) v=mix(v,algs[id]); }
    let key=sprintf('AF1-%d-%d-%08x',count,length(exts),v);
    // Local development captures only. Shared TLS stacks can produce identical
    // profiles, so expose a similarity hint and never an application verdict.
    let hint=!alpn && key in ['AF1-18-10-bc44a78a','AF1-36-3-923b8917'] &&
        match(name,/^www\.[a-z0-9]{4,56}\.(com|net)$/) ? 'Tor-like handshake (unconfirmed)' : null;
    return {key,alpn,hint};
};

// Strictly bounded DER TLV reader. Only walk the leaf's TBSCertificate
// extensions. A SAN is an unverified assertion, never an authorization.
function take(s,c,tag) {
    let i=c.p;
    if (i+2>c.end || ord(s,i)!=tag) return null;
    let n=ord(s,i+1); i+=2;
    if (n>=128) {
        let bytes=n-128;
        if (!bytes || bytes>2 || i+bytes>c.end || !ord(s,i)) return null;
        n=bytes==1?ord(s,i):u16(s,i);
        if (n<128) return null;
        i+=bytes;
    }
    if (i+n>c.end) return null;
    c.p=i+n;
    return {p:i,end:i+n};
}
function san(s,box,name) {
    let names=take(s,box,48), count=0, covered=false, one=false, office=false;
    if (!names || box.p!=box.end) return null;
    while (names.p<names.end) {
        if (++count>128) return null;
        let tag=ord(s,names.p), x=take(s,names,tag);
        if (!x) return null;
        if (tag!=130) continue;
        if (x.end-x.p>253 || x.end<=x.p) return null;
        let host=substr(s,x.p,x.end-x.p);
        if (index(host,chr(0))>=0) return null;
        // Skip unsupported wildcard placements without discarding other valid SANs.
        if (!match(host,/^(\*\.)?[a-zA-Z0-9.-]+$/)) continue;
        host=lc(host);
        if (host==name || (substr(host,0,2)=='*.' && substr(name,index(name,'.'))==substr(host,1))) covered=true;
        if (match(host,/(^|\.)svc\.ms$/)) one=true;
        if (match(host,/(^|\.)officeapps\.live\.com$/)) office=true;
    }
    if (!count || !covered) return null;
    return one && office ? 'Shared SAN' : one ? 'SAN match / OneDrive' :
        office ? 'SAN match / Microsoft 365' : 'SAN match';
}
function leaf(s,c,name) {
    let cert=take(s,c,48);
    if (!cert || c.p!=c.end) return null;
    let tbs=take(s,cert,48);
    if (!tbs || !take(s,cert,48) || !take(s,cert,3) || cert.p!=cert.end) return null;
    if (!take(s,tbs,160)) return null;
    for (let tag in [2,48,48,48,48,48]) if (!take(s,tbs,tag)) return null;
    let box=take(s,tbs,163);
    if (!box || tbs.p!=tbs.end) return null;
    let exts=take(s,box,48), result=null, n=0;
    if (!exts || box.p!=box.end) return null;
    while (exts.p<exts.end) {
        if (++n>48) return null;
        let x=take(s,exts,48);
        if (!x) return null;
        let oid=take(s,x,6);
        if (!oid) return null;
        if (x.p<x.end && ord(s,x.p)==1 && !take(s,x,1)) return null;
        let data=take(s,x,4);
        if (!data || x.p!=x.end) return null;
        if (oid.end-oid.p==3 && hexenc(substr(s,oid.p,3))=='551d11') {
            if (result) return null;
            result=san(s,data,name);
            if (!result) return null;
        }
    }
    return result;
}
// Require an opening ServerHello followed by a visible Certificate.
// Accept a complete leaf even when later chain entries span more packets.
export function certificate(s,name) {
    let p=0, hs='', records=0;
    while (p<length(s)) {
        if (length(s)-p<5) return null;
        let len=u16(s,p+3);
        if (++records>12 || !len || len>16384 || ord(s,p)!=22 || ord(s,p+1)!=3) return false;
        hs+=substr(s,p+5,len); p+=5+len;
        if (length(hs)<4) continue;
        if (ord(hs,0)!=2) return false;
        let q=4+u24(hs,1);
        if (q<42 || q>4096) return false;
        if (length(hs)<q+4) continue;
        if (u16(hs,4)>771 || ord(hs,q)!=11) return false;
        let i=39+ord(hs,38)+3;
        if (i>q) return false;
        if (i<q) {
            if (i+2>q || i+2+u16(hs,i)!=q) return false;
            for (i+=2;i<q;) {
                if (i+4>q || u16(hs,i)==43) return false;
                i+=4+u16(hs,i+2);
            }
            if (i!=q) return false;
        }
        if (length(hs)<q+10) continue;
        let list=u24(hs,q+4), size=u24(hs,q+7);
        if (list+3!=u24(hs,q+1) || !size || size+3>list || q+10+size>8192) return false;
        if (length(hs)<q+10+size) continue;
        return leaf(hs,{p:q+10,end:q+10+size},name) || false;
    }
    return null;
};
