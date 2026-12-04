import re,os,html,json,glob
def clean(s):
    s=re.sub(r'<[^>]+>',' ',s); s=html.unescape(s); return re.sub(r'\s+',' ',s).strip()
out={}
for fn in glob.glob('tmp/arts/*.html'):
    h=open(fn,encoding='utf-8',errors='replace').read()
    m=re.search(r'<h1[^>]*>(.*?)</h1>',h,re.S)
    title=clean(m.group(1)) if m else ''
    # body
    body=h
    i=h.find('block_')
    # take paragraphs after doc_content
    ps=re.findall(r'<p[^>]*class="s_(\d+)"[^>]*>(.*?)</p>',h,re.S)
    paras=[]
    for cls,txt in ps:
        t=clean(txt)
        if not t: continue
        paras.append(t)
    out[os.path.basename(fn)]={'title':title,'paras':paras[:40]}
json.dump(out,open('tmp/arts_text.json','w'),ensure_ascii=False,indent=1)
print(len(out))
