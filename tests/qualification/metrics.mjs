// Integer millisecond histogram, bounded independently of soak duration.
export class Samples {
  buckets=new Uint32Array(15002);
  count=0;
  errors=0;
  add(ms,ok) {
    this.buckets[Math.min(15001,Math.ceil(ms))]++;
    this.count++;
    if(!ok) this.errors++;
  }
  percentile(p) {
    let remaining=Math.ceil(this.count*p);
    if(!remaining) return null;
    for(const [ms,count] of this.buckets.entries()) if((remaining-=count)<=0) return ms;
  }
  toJSON() {
    return {requests:this.count,errors:this.errors,p50:this.percentile(.50),p95:this.percentile(.95),p99:this.percentile(.99)};
  }
}

export function phases(full,peak) {
  if(!Number.isInteger(peak) || peak<1 || peak>500) throw Error('Set synthetic session checks per second from 1 to 500.');
  return [['peak',full?3600:12],['burst',full?900:8],['soak',full?86400:12]].map(([name,seconds])=>({
    name,seconds,rate:peak*(name==='burst'?2:1),loginInterval:(full?24:12)/(name==='burst'?2:1)
  }));
}

export function meetsTargets(p) {
  return p.missed===0 && ['session','password','factor','reset'].every(k=>
    p[k]?.requests>0 && p[k].errors===0 && p[k].p95>0 && p[k].p95<(k==='session'?100:k==='reset'?15001:750));
}
