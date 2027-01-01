// Everyday NFLOG only. Keep the system socket limits and other consumers unchanged.
static int receive_capacity(int fd){
    int size=0,request=512*1024;
    socklen_t len=sizeof(size);
    if(getsockopt(fd,SOL_SOCKET,SO_RCVBUF,&size,&len))return -1;
    if(size<request){
        if(setsockopt(fd,SOL_SOCKET,SO_RCVBUF,&request,sizeof(request)))return size;
        if(getsockopt(fd,SOL_SOCKET,SO_RCVBUF,&size,&len))return -1;
    }
    return size;
}
static void nf_gap(void){
    // A missing opening must never attach a later packet to an old lifetime.
    memset(grants,0,sizeof(grants));
    overflows++;
    if(!(overflows & (overflows-1)))printf("NF_GAP %u\n",overflows);
}
static int nf_ready(int fd,short events){
    if(events&(POLLHUP|POLLNVAL))return -1;
    if(events&POLLERR){
        int err=0;socklen_t len=sizeof(err);
        if(getsockopt(fd,SOL_SOCKET,SO_ERROR,&err,&len)||err!=ENOBUFS)return -1;
        nf_gap();
    }
    return 0;
}
static int nf_read_batch(int fd,struct nf_consumer *c,struct capture_stats *s){
    // Bound work between checks for the stop pipe, scope and deadlines.
    for(int i=0;i<32;i++){
        int rc=log_drain(fd,nf_packet,c,s,0);
        if(rc<0)return -1;
        if(rc==2){nf_gap();continue;}
        if(!rc)break;
    }
    return 0;
}
