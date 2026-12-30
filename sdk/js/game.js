// Evaluated once in an isolated QuickJS context. See packet.rs for offsets.
(write => {
  "use strict";
  delete globalThis.Date;
  delete globalThis.performance;
  globalThis.console = { log: (...args) => write(0, args.join(" ").slice(0,512)) };
  const map = globalThis.__map;
  delete globalThis.__map;
  const kinds = ["tinker","rifleman","furnace","tank","walker","gyro"];
  const buildings = ["citadel","boiler","pump","barracks","works","skydock","tower"];
  const states = [null,"idle","move","attack","target","hold","mine","build","repair"];
  const id = a => typeof a === "number" ? a : a?.id;
  const point = a => {
    if (Array.isArray(a)) a = {x:a[0],y:a[1]};
    if (!Number.isFinite(a?.x) || !Number.isFinite(a?.y)) throw TypeError("expected {x,y} or [x,y]");
    if (!Number.isFinite(Math.fround(a.x)) || !Number.isFinite(Math.fround(a.y)))
      throw RangeError("point outside numeric range");
    return {x:a.x,y:a.y};
  };
  const send = o => write(1,JSON.stringify(o));
  const lookup = (table,k) => {
    const i = table.indexOf(k);
    if (i < 0) throw TypeError("unknown kind: " + k);
    return i;
  };

  // null ids means the combat units in this snapshot. Empty user selections
  // are always no-ops. The host never receives references into QuickJS.
  class Group {
    constructor(ids) { this.ids = ids; }
    order(action, extra) {
      if (this.ids?.length === 0) return;
      send({do:action, units:this.ids || [], ...extra});
    }
    move(p) { this.order("move", point(p)); }
    attack(p) { this.order("attack", point(p)); }
    hold() { this.order("hold"); }
    target(t) { this.order("target",{target:id(t)}); }
    mine(o) { this.order("mine",{ore:id(o)}); }
    repair(t) { this.order("repair",{target:id(t)}); }
  }
  // Plain fields, so that copying and JSON work. Built by a literal: a
  // constructor call and an id list for every unit cost far more fuel.
  class Unit extends Group {
    get ids() { return [this.id]; }
    set ids(_) {}
    build(kind,p) {
      lookup(buildings,kind);
      send({do:"build",kind,unit:this.id,...(p && point(p))});
    }
  }
  const proto=Unit.prototype;
  const unit=(a,i) => {
    const cd=a[i+8];
    return {__proto__:proto,id:a[i],owner:a[i+1],kind:kinds[a[i+2]|0],x:a[i+3],y:a[i+4],
      hp:a[i+5],maxHp:a[i+6],state:states[a[i+7]|0],cooldown:cd<0 ? null : cd};
  };

  // Every unit is built at most once per view. Callers get their own list.
  function units(a,t,k,seen) {
    const result=[], filter=k==null ? -1 : lookup(kinds,k), end=a[t+1]|0;
    // |0: a float used as an index is turned into text first, which is very slow
    for (let i=a[t]|0;i<end;i+=9)
      if (filter<0 || a[i+2]===filter) result.push(seen[i] ??= unit(a,i));
    return result;
  }
  function structures(a,t,k) {
    const result=[];
    for (let i=a[t]|0,end=a[t+1]|0,q;i<end;i+=10+q) {
      q=a[i+9]|0;
      const kind=buildings[a[i+2]|0];
      if (k && k!==kind) continue;
      const queue=[];
      for (let j=0;j<q;j++) queue.push(kinds[a[i+10+j]|0]);
      result.push({id:a[i],owner:a[i+1],kind,x:a[i+3],y:a[i+4],hp:a[i+5],
        maxHp:a[i+6],built:a[i+7],seenTick:a[i+8],queue});
    }
    return result;
  }
  class Game {
    constructor(buffer,extra) {
      const a=this._a=new Float32Array(buffer);
      this.tick=a[0]; this.time=a[0]/10; this.brass=a[1]; this.aether=a[2];
      this.steamUsed=a[3]; this.steamCap=a[4]; this.steamFree=a[4]-a[3];
      this.map=map;
      this._extra=extra;
    }
    get _meta() { return this._m ??= this._extra ? JSON.parse(this._extra) : [[],[],null]; }
    get events() { return this._meta[0]; }
    get telegrams() { return this._meta[1]; }
    get memo() {
      const value=this._meta[2];
      try { return value==null ? null : JSON.parse(value); } catch { return value; }
    }
    get players() {
      if (this._players) return this._players;
      const a=this._a, result=[];
      for (let i=a[5]|0,end=a[6]|0;i<end;i+=4)
        result.push({id:result.length,alive:!!a[i],points:a[i+1],x:a[i+2],y:a[i+3]});
      return this._players=result;
    }
    weakestEnemy() {
      let best=null;
      for (const p of this.players)
        if (p.id && p.alive && (!best || p.points<best.points)) best=p;
      return best;
    }
    units(kind) { return units(this._a,6,kind,this._u ??= {}); }
    buildings(kind) { return structures(this._a,8,kind); }
    get enemies() { return this._enemies ??= units(this._a,7,null,{}); }
    get enemyBuildings() { return this._eb ??= structures(this._a,9); }
    get relays() {
      if (this._relays) return this._relays;
      const a=this._a, result=[];
      for (let i=a[11]|0,end=a[12]|0;i<end;i+=7)
        result.push({id:a[i],x:a[i+1],y:a[i+2],owner:a[i+3]<0?null:a[i+3],
          capturing:a[i+4]<0?null:a[i+4],progress:a[i+5],worth:a[i+6]});
      return this._relays=result;
    }
    nearestRelayNotMine(from=this.players[0]) {
      let best=null, d=Infinity;
      for (const r of this.relays) {
        const dist=(r.x-from.x)**2+(r.y-from.y)**2;
        if (r.owner!==0 && dist<d) { best=r; d=dist; }
      }
      return best;
    }
    get ores() {
      if (this._ores) return this._ores.slice();
      const a=this._a,result=[];
      for (let i=a[12]|0,end=a[13]|0;i<end;i+=4)
        result.push({id:a[i],x:a[i+1],y:a[i+2],amount:a[i+3]});
      return (this._ores=result).slice();
    }
    shells() {
      const a=this._a,result=[];
      for (let i=a[10]|0,end=a[11]|0;i<end;i+=6)
        result.push({owner:a[i],x:a[i+1],y:a[i+2],landTick:a[i+3],radius:a[i+4],damage:a[i+5]});
      return result;
    }
    count(k) {
      const i=kinds.indexOf(k);
      return this._a[i<0 ? 20+lookup(buildings,k) : 14+i];
    }
    mine(ore) { if (this._a[29]) send({do:"mine", units:[], ore:id(ore)}); }
    build(kind,n=1,p) {
      if (typeof n==="object") { p=n; n=1; }
      if (this._a[20+lookup(buildings,kind)]<n && !this._a[27])
        send({do:"build",kind,...(p && point(p))});
    }
    train(kind,n=1,producer) {
      if (this._a[14+lookup(kinds,kind)]<n)
        send({do:"train",kind,count:1,building:id(producer)});
    }
    rally(p,producer) { send({do:"rally",building:id(producer),...point(p)}); }
    cancel(producer) { send({do:"cancel",building:id(producer)}); }
    resign() { send({do:"resign"}); }
    group(name,list) {
      if (list==null && name==="army") return new Group(null);
      return new Group((list ?? this.units(name==="workers"?"tinker":name)).map(id));
    }
    place(at) {
      if (at==="home") return this.players[0];
      if (at==="centre" || at==="center") return {x:0,y:0};
      if (at==="enemy") return this.weakestEnemy();
      if (at==="relay") return this.nearestRelayNotMine();
      if (Array.isArray(at)) return point(at);
      return null;
    }
    obey(name,list) {
      if (!this._a[28]) return false;
      let used=false;
      for (const o of this.telegrams) {
        if (name && name!==o.group) continue;
        if (!list && !["army","workers",...kinds].includes(o.group)) continue;
        let selection=list;
        if (o.count!=null) {
          selection ??= o.group==="army" ? this.units().filter(u=>u.kind!=="tinker")
                       : this.units(o.group==="workers"?"tinker":o.group);
          selection=selection.slice(0,o.count);
        }
        const g=this.group(o.group,selection), p=this.place(o.at);
        if (o.do==="hold") g.hold();
        else if (o.do==="mine" && o.group!=="army") g.mine();
        else if (p && o.do==="move") g.move(p);
        else if (p && o.do==="attack") g.attack(p);
        else continue;
        used=true;
      }
      return used;
    }
  }
  return (think,buf,extra) => {
    const result=think(new Game(buf,extra));
    if (result instanceof Promise) throw TypeError("think(g) must be synchronous");
  };
})
