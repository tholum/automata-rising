import subprocess,random,os,sys,glob
from concurrent.futures import ThreadPoolExecutor as P
A='/tmp/ar-target-lead/release/ar'; R=os.path.expanduser('~/PersonalProjects/automata-rising/bots/')
bots=[R+x+'.js' for x in('house','rush','relay','economy','starter')]+[f'/tmp/ar-var/{x}.js' for x in('base','fast','fastlean','workers','furn')]+[f'/tmp/ar-var2/{x}.js' for x in('allin','mix80','tank80','mix110')]
r=random.Random(5); J=[]
for i in range(560):
    n=2 if i%5<2 else r.choice([3,4,5,6,7,8]); J.append((i,r.choice(['foundry','gearworks','causeway']),[r.choice(bots) for _ in range(n)]))
def go(j): subprocess.run([A,'match','--map',j[1],'--seed',str(7000+j[0]),*j[2],'--replay',f'/tmp/ar-data/{j[0]}.gz'],capture_output=True)
with P(7) as p: list(p.map(go,J))
print(len(glob.glob('/tmp/ar-data/*.gz')))
