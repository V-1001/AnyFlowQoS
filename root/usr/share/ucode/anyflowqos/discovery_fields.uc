// Discovery summaries never contain payload values. Compare only same-lifetime openings.
export function usable_fields(d) {
    return type(d)=='object' && d.v==1 && type(d.u)=='int' && type(d.d)=='int' &&
        d.u>=0 && d.d>=0 && d.u<=255 && d.d<=255 && (d.u || d.d) &&
        type(d.samples)=='int' && d.samples>=6 && d.samples<=1400;
};
export function supports(d,row,sig,since,now) {
    if (!usable_fields(d) || type(row)!='array' || length(row)!=4 ||
        type(row[0])!='int' || row[0]<since || row[0]>now+1000 || now-row[0]>15000 ||
        type(row[1])!='int' || type(row[2])!='int' || type(sig)!='string' ||
        type(row[3])!='string' || split(row[3],' m=')[0]!=split(sig,' m=')[0])return false;
    return (row[1]&d.u)==d.u && (row[2]&d.d)==d.d;
};
