import fs from 'fs';import zlib from 'zlib';import {initSync,WasmSim} from './ar_sim.js';
initSync({module:fs.readFileSync('./ar_sim_bg.wasm')});
const C=[0,50,100,225,220,170], S=+process.argv[2],N=+process.argv[3],out=[];
for(let i=S;i<560;i+=N){
  const L=zlib.gunzipSync(fs.readFileSync(`/tmp/ar-data/${i}.gz`)).toString().trim().split('\n').map(l=>JSON.parse(l));
  const cfg=L[0].config,s=new WasmSim(JSON.stringify(cfg)),n=cfg.players,rows=[];let k=1,res;
  while(!(res=s.resultJson())&&s.tick()<6001){
    const t=s.tick();
    if(t%100===0){const r=s.render(),f=Array.from({length:n},()=>[0,0,0,0,0,0,0]);
      for(let j=0;j<r.units.length;j+=9){const u=r.units,o=u[j+1];if(u[j+2]===0)f[o][1]++;else f[o][0]+=C[u[j+2]]*(.35+.65*u[j+6]/u[j+7])}
      for(let j=0;j<r.buildings.length;j+=10){const b=r.buildings,o=b[j+1];if(b[j+2]===0)f[o][4]=b[j+5]/b[j+6];else if(b[j+2]>=3&&b[j+2]<=5&&b[j+7]>=1)f[o][5]++}
      for(let j=0;j<r.relays.length;j+=7){const o=r.relays[j+3];if(o>=0)f[o][3]+=r.relays[j+6]}
      for(let j=0;j<n;j++){f[j][2]=r.players[j*7+1];f[j][6]=r.players[j*7]}
      rows.push([t,f])}
    if(k<L.length&&L[k].tick===t)s.step(JSON.stringify(L[k++].orders));else s.step('[]');
  }
  out.push({i,n,w:JSON.parse(res).winner,how:JSON.parse(res).how,rows});s.free();
}
fs.writeFileSync(`o${S}.json`,JSON.stringify(out));
