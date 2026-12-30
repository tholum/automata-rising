# /// script
# dependencies=["numpy","scipy"]
# ///
import json,glob,numpy as np
from scipy.optimize import minimize
G=[g for f in glob.glob('/tmp/ar-feat/o*.json') for g in json.load(open(f))]
print(len(G),'games',sum(g['how']=='knockout' for g in G),'ko')
def feats(t,f):
    f=np.array(f,float); ph=t/6000; left=max(0,6000-max(t,900))/10
    army=np.log(f[:,0]+150); tk=np.log(f[:,1]+2); proj=(f[:,2]+f[:,3]*left*.5)/300; hp=f[:,4]; pr=np.log(f[:,5]+1)
    return np.stack([army,army*ph,tk,tk*ph,f[:,2]/300*ph**4*4,proj,hp,pr],1),f[:,6]>0
D=[]
for g in G:
    for t,f in g['rows']:
        x,a=feats(t,f)
        if a.sum()<2: continue
        ids=np.flatnonzero(a); 
        if g['w'] not in ids: continue
        X=np.zeros((8,x.shape[1])); m=np.zeros(8,bool); X[:len(ids)]=x[ids]; m[:len(ids)]=1
        D.append((g['i'],t,g['n'],X,m,list(ids).index(g['w']),f, ids, g['w']))
X=np.stack([d[3] for d in D]); M=np.stack([d[4] for d in D]); Y=np.array([d[5] for d in D]); I=np.array([d[0] for d in D]); T=np.array([d[1] for d in D]); N=np.array([d[2] for d in D]); W=1/np.array([np.sum(I==i) for i in I])
def P(w,X,M):
    s=np.where(M,X@w,-1e9); s-=s.max(1,keepdims=True); e=np.exp(s); return e/e.sum(1,keepdims=True)
def fit(ix):
    x,m,y,wt=X[ix],M[ix],Y[ix],W[ix]
    def L(w):
        p=P(w,x,m); r=np.arange(len(y)); g=np.einsum('n,nk,nkf->f',wt,p,x)-np.einsum('n,nf->f',wt,x[r,y])
        return -(wt*np.log(p[r,y]+1e-12)).sum()+.5*(w@w)*.2, g+.2*w
    return minimize(L,np.zeros(X.shape[2]),jac=True,method='L-BFGS-B').x
te=I%4==0; w=fit(~te); p=P(w,X[te],M[te]); y=Y[te]; r=np.arange(len(y)); fav=p.argmax(1)
print('weights',w.round(3).tolist())
pts=np.array([max(range(len(d[7])),key=lambda k:(d[6][d[7][k]][2],d[6][d[7][k]][0]))==d[5] for d in D])[te]
for lo,hi in((0,900),(900,1800),(1800,3000),(3000,4500),(4500,6001)):
    for nm,q in(('2p',N[te]==2),('3-8p',N[te]>2)):
        s=q&(T[te]>=lo)&(T[te]<hi)
        if s.sum(): print(lo,nm,'n',s.sum(),'favourite right',round((fav==y)[s].mean(),2),'points leader right',round(pts[s].mean(),2),'avg confidence',round(p.max(1)[s].mean(),2))
c=p.max(1); print('calibration',[(b/10,int(((c>=b/10)&(c<b/10+.1)).sum()),round((fav==y)[(c>=b/10)&(c<b/10+.1)].mean(),2)) for b in range(1,10) if ((c>=b/10)&(c<b/10+.1)).sum()])
print('final weights',fit(np.ones(len(Y),bool)).round(3).tolist())
