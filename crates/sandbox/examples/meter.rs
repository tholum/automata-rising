//! Usage: cargo run -p ar-sandbox --release --example meter -- CASE
//! Measure CPU with getrusage on the child, or /usr/bin/time -f '%U %S %M'.
use ar_proto::*;
use ar_sandbox::Bot;
fn main() {
    let case = std::env::args().nth(1).unwrap();
    let body=match case.as_str() {
        "mix"=>"let i=0; while(true){ const a={x:Math.sin(i++),y:Math.random()}; if (a.y<0.002) console.log(a.x) }",
        "loop"=>"for(;;){}",
        "fill"=>"for(;;) new Uint8Array(4000000).fill(1)",
        "set"=>"let a=new Uint8Array(3000000),b=new Uint8Array(a.length);for(;;) a.set(b)",
        "copy"=>"let a=new Uint8Array(6000000);for(;;) a.copyWithin(0,500000)",
        "repeat"=>"for(;;) 'x'.repeat(4000000)",
        "slice"=>"let a=new Uint8Array(3000000);for(;;) a.slice()",
        "concat"=>"let a='x'.repeat(1000000);for(;;) (a+a).charCodeAt(1999999)",
        "sort"=>"let a=new Uint8Array(1000000);for(;;) a.sort()",
        "regex"=>"for(;;) /^(a+)+$/.test('a'.repeat(50)+'b')",
        "cache"=>"let a=new Uint8Array(7000000);for(;;)a[(Math.random()*a.length)|0]++",
        "gc"=>"let a=[];for(;;){let o={a}; a.push(o); if(a.length>3000)a=[];}",
        "orders"=>"for(;;) g.group('army').attack([1,2])",
        "log"=>"for(;;)console.log('X'.repeat(512))",
        _=>panic!("unknown case"),
    };
    let map = MapInfo {
        map: MapKind::Foundry,
        players: 2,
        base_radius: 20.,
        world_radius: 40.,
        walls: vec![],
        ores: vec![],
        vents: vec![],
        relays: vec![],
    };
    let mut bot = Bot::new(&format!("function think(g){{{body}}}"), 123, &map).unwrap();
    let v = View::default();
    let mut fuel = 0;
    let mut ticks = 0;
    while fuel < 2_000_000_000u64 {
        let s = bot.advance(Some(&v), &[], None);
        if let Some(e) = s.error {
            assert!(e.contains("50 fuel"), "{case} {e}");
        }
        fuel += s.fuel;
        ticks += 1;
    }
    println!("{case} {fuel} {ticks}");
}
