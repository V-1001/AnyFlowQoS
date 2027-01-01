// SPDX-License-Identifier: GPL-3.0-or-later
// Included only by the application-display builds. Keep the original four
// fields for UDP. The fifth field prevents legacy UDP previews from seeing TCP.
#pragma once
#include <stdio.h>
#include <string.h>
#include <syslog.h>
#include <unistd.h>
#include "eyes.h"
#include "native_store.h"

#include <stdlib.h>
// The Worker admits at most 2048 lifetimes per block. Only entries with a
// published badge need revocation. The ordinary data path does no scan.
static struct tuple label_tcp[2048];
static unsigned label_n, label_bytes;
#define LABEL_CAP 262144u
static void label_fault(void){
    static int reported;
    if(!reported)syslog(LOG_WARNING,"AnyFlowQoS live label output unavailable. Classification continues.");
    reported=1;
}
// One writer per private session. Keep recent complete rows across a busy
// block. Atomic publication allows concurrent readers to finish the old file.
static int compact_labels(const struct memory *m){
    FILE *in=fopen("labels","r");
    if(!in)return -1;
    FILE *out=fopen("labels.new","w");
    if(!out){fclose(in);return -1;}
    int failed=0;
    unsigned kept=0;
    char buf[256];
    // Retain complete older TCP histories (including revocations) and UDP
    // ports still in opening Memory. Never keep a partial older history just
    // to fit. Reserve half for recent activity and a quarter for new writes.
    unsigned char ports[8192]={0};
    for(unsigned i=0;i<m->count;i++)if(m->items[i].proto==17&&!m->items[i].ended){
        unsigned port=m->items[i].key.sport;
        ports[port>>3]|=1u<<(port&7);
    }
    unsigned consumed=0;
    while(consumed<label_bytes-LABEL_CAP/2){
        if(!fgets(buf,sizeof(buf),in)||!strchr(buf,'\n')){failed=1;break;}
        unsigned n=strlen(buf);
        consumed+=n;
        unsigned long port=strtoul(buf,NULL,10);
        if(!strstr(buf," TCP")&&(port>65535||!(ports[port>>3]&(1u<<(port&7)))))continue;
        if(kept+n>LABEL_CAP/4){
            if(fclose(out)){fclose(in);unlink("labels.new");return -1;}
            out=fopen("labels.new","w");
            if(!out){fclose(in);return -1;}
            kept=0;
            if(fseek(in,(long)label_bytes-LABEL_CAP/2,SEEK_SET))failed=1;
            int ch;
            while(!failed&&(ch=fgetc(in))!='\n')if(ch==EOF)failed=1;
            puts("LABEL_PRESSURE");
            break;
        }
        if(fwrite(buf,1,n,out)!=n){failed=1;break;}
        kept+=n;
    }
    if(!failed){
        size_t n;
        while(!failed&&(n=fread(buf,1,sizeof(buf),in))){
            if(fwrite(buf,1,n,out)!=n)failed=1;
            kept+=(unsigned)n;
        }
        if(ferror(in))failed=1;
    }
    fclose(in);
    if(fclose(out)||failed||rename("labels.new","labels")){unlink("labels.new");return -1;}
    label_bytes=kept;
    puts("LABEL_WINDOW");fflush(stdout);
    return 0;
}
static void live_label(const struct memory *m,const struct packet *p,const char *name,uint64_t epoch_ms,int early){
    int tcp=p->transport==6;
    int boundary=tcp && ((p->flags&5) || (p->flags&0x12)==2);
    int udp_open=0;
#if defined(ROUTER_NF) && defined(LAB_MATRIX_LIFE)
    // Only the first original datagram, marked by conntrack, proves an
    // opening. A packet arriving mid-stream at Worker startup cannot do so.
    udp_open=p->transport==17 && p->opening && p->dst.port==443;
#endif
    if((!name&&!boundary&&!udp_open)||p->family!=4||(!tcp&&p->transport!=17)||(!m->selected&&!m->whole_lan)||
       !epoch_ms)return;
    if(name&&(!*name||strlen(name)>127||(!strcmp(name,"-")&&!(tcp&&early))||
        strspn(name,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-")!=strlen(name)))return;
    int up=0,down=0;
    if(m->whole_lan){
        up=on_lan(p->src.ip);
        down=on_lan(p->dst.ip);
    }
    for(unsigned i=0;i<m->selected;i++){
        up|=!memcmp(p->src.ip,&m->devices[i],4);
        down|=!memcmp(p->dst.ip,&m->devices[i],4);
    }
    if(up==down)return;
    if(!up && udp_open)return;
    const struct endpoint *a=up?&p->src:&p->dst,*b=up?&p->dst:&p->src;
    if(tcp){
        struct tuple key={.sport=a->port,.dport=b->port};
        memcpy(&key.local,a->ip,4);memcpy(&key.remote,b->ip,4);
        unsigned i=0;
        while(i<label_n&&memcmp(&key,label_tcp+i,sizeof(key)))i++;
        if(boundary){
            // The stock tap skips 443. Preserve a web SYN even before
            // a label exists, including the first SYN after block rollover.
            if(i<label_n)label_tcp[i]=label_tcp[--label_n];
            else if(!up || b->port!=443 || (p->flags&0x17)!=2)return;
            name="-";  // Revoke a known TCP label on close or a fresh SYN.
        }else if(i==label_n){
            if(label_n>=sizeof(label_tcp)/sizeof(label_tcp[0])){label_fault();return;}
            label_tcp[label_n++]=key;
        }
    }
    if(label_bytes>LABEL_CAP-(udp_open?512:256) && compact_labels(m)){label_fault();return;}
    FILE *out=fopen("labels","a");
    if(!out){label_fault();return;}
    char owner[18]="";
    if(m->whole_lan||m->selected>1)snprintf(owner,sizeof(owner),"@%u.%u.%u.%u",a->ip[0],a->ip[1],a->ip[2],a->ip[3]);
    const char *suffix=!tcp?"":(p->flags&0x17)==2?" TCP open":early&&!boundary?" TCP early":" TCP";
    // A first datagram can also finish classification. Publish its boundary
    // before the result, even if this lifetime never gets a label.
    if(udp_open){
        int n=fprintf(out,"%u%s %u.%u.%u.%u:%u - %llu UDP open\n",a->port,owner,
            b->ip[0],b->ip[1],b->ip[2],b->ip[3],b->port,(unsigned long long)(epoch_ms/1000));
        if(n<=0){fclose(out);label_fault();return;}
        label_bytes+=n;
    }
    if(name){
        int n=fprintf(out,"%u%s %u.%u.%u.%u:%u %s %llu%s\n",a->port,owner,b->ip[0],b->ip[1],b->ip[2],b->ip[3],
            b->port,name,(unsigned long long)(epoch_ms/1000),suffix);
        if(n<=0){fclose(out);label_fault();return;}
        label_bytes+=n;
    }
    if(fclose(out))label_fault();
}
