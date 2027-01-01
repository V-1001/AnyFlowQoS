// SPDX-License-Identifier: GPL-3.0-or-later
// A session has one fixed, positive set of IP / hardware address bindings.
// Never expand an empty filter into a subnet. The stock tap rewrites Ethernet.
#pragma once
#include <arpa/inet.h>
#include <strings.h>
struct scope_entry { char ip[16],mac[18]; };
static struct scope_entry scope_entries[DEVICE_LIMIT];
static unsigned scope_count,scope_misses;
static int scope_verified;
static int scope_init(const struct memory *m,const char *text){
    if(!text)return m->selected==1;
    char buf[DEVICE_LIMIT*18];
    if(strlen(text)>=sizeof(buf))return 0;
    strcpy(buf,text);
    char *cur=buf;
    for(unsigned i=0;i<m->selected;i++){
        struct scope_entry *item=&scope_entries[i];
        char *mac=strsep(&cur,",");
        if(!mac||strlen(mac)!=17||!inet_ntop(AF_INET,&m->devices[i],item->ip,sizeof(item->ip)))return 0;
        for(unsigned j=0;j<17;j++){
            if(j%3==2?mac[j]!=':':!strchr("0123456789abcdef",mac[j]))return 0;
        }
        strcpy(item->mac,mac);
        for(unsigned j=0;j<i;j++)if(!strcmp(scope_entries[j].ip,item->ip)||!strcmp(scope_entries[j].mac,mac))return 0;
    }
    scope_count=m->selected;
    return cur==NULL && scope_count;
}
static int scope_current(void){
    if(!scope_count)return 1;
    int seen[DEVICE_LIMIT]={0};
    time_t now=time(NULL);
    for(int arp=0;arp<=1;arp++){
        FILE *fp=fopen(arp?"/proc/net/arp":"/tmp/dhcp.leases","r");
        if(!fp)continue;
        char line[1024],ip[16],mac[18],dev[32];
        unsigned flags;
        unsigned long long expiry;
        while(fgets(line,sizeof(line),fp)){
            if(!strchr(line,'\n')){
                int ch;
                while((ch=fgetc(fp))!='\n'&&ch!=EOF){}
                continue;
            }
            if(arp){
                if(sscanf(line,"%15s %*s %x %17s %*s %31s",ip,&flags,mac,dev)!=4||!(flags&2)||strcmp(dev,lan_device))continue;
            }else if(sscanf(line,"%llu %17s %15s",&expiry,mac,ip)!=3||(expiry&&expiry<=(unsigned long long)now))continue;
            for(unsigned i=0;i<scope_count;i++)if(!strcmp(scope_entries[i].ip,ip)){
                if(strcasecmp(scope_entries[i].mac,mac)){fclose(fp);return 0;}
                seen[i]=1;
            }
        }
        int err=ferror(fp);
        fclose(fp);
        if(err)return 0;
    }
    // A temporarily empty lease source pauses delivery to both Brains.
    // An actual conflict above always ends the session immediately.
    for(unsigned i=0;i<scope_count;i++)if(!seen[i])return scope_verified && ++scope_misses<3;
    scope_verified=1;
    scope_misses=0;
    return 1;
}
#if !defined(ROUTER_NF) && !defined(AFQ_TC_DUAL)
static int scope_filter(char *out,size_t cap,const char *direction,const char *legacy,int copy){
    if(!strcmp(legacy,"lan")){
        char net[INET_ADDRSTRLEN],router[INET_ADDRSTRLEN];
        if(!inet_ntop(AF_INET,&lan_network,net,sizeof(net))||!inet_ntop(AF_INET,&lan_router,router,sizeof(router)))return 0;
        int n=snprintf(out,cap,"%s net %s/%s and not %s host %s",direction,net,getenv("AFQ_BITS"),direction,router);
        return n>0 && (size_t)n<cap;
    }
    if(!scope_count)return snprintf(out,cap,"%s host %s",direction,legacy)>0;
    size_t used=0;
    for(unsigned i=0;i<scope_count;i++){
        struct scope_entry *s=&scope_entries[i];
        int n=snprintf(out+used,cap-used,"%s(%s host %s%s%s%s%s)",i?" or ":"",direction,s->ip,
            copy?"":" and ether ",copy?"":direction,copy?"":" ",copy?"":s->mac);
        if(n<=0||(size_t)n>=cap-used)return 0;
        used+=n;
    }
    return used>0;
}
#endif
