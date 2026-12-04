import json,os,sys
sys.path.insert(0,'tools')
from acts import PLAN, EXTRA, ACTS
from fetch_norm import fetch
import concurrent.futures as cf
OUT='tmp/arts'; os.makedirs(OUT,exist_ok=True)
idx=json.load(open('/tmp/index.json'))
GID={k:v[3] for k,v in ACTS.items()}
plans=list(PLAN.values())
for e in EXTRA: plans.append([e])
pairs=set()
for plan in plans:
    for short,arts in plan:
        for art,part in arts:
            if art is not None: pairs.add((short,art))
urls={}; miss=[]
for short,art in sorted(pairs):
    d=idx.get(GID.get(short,''))
    a=(d['arts'].get(art) if d else None)
    if not a: miss.append((short,art)); continue
    urls[(short,art)]='https://base.garant.ru'+a[1]
def do(item):
    (short,art),url=item
    fn=f"{OUT}/{short.replace(' ','_').replace('№','N').replace('.','')}__kv_{art}.html"
    if os.path.exists(fn) and os.path.getsize(fn)>2000: return 'cached'
    try:
        h=fetch(url); open(fn,'w',encoding='utf-8').write(h); return 'ok'
    except Exception as e: return f'ERR {e}'
with cf.ThreadPoolExecutor(8) as ex:
    for r,v in ex.map(do,list(urls.items())):
        if r not in ('ok','cached'): print(v,r,flush=True)
print('TOTAL',len(urls),'MISSING',miss)
