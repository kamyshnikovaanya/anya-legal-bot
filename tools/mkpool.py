import os, sys, subprocess, glob
src = sys.argv[1]; dst = sys.argv[2]
os.makedirs(dst, exist_ok=True)
print(sorted(os.path.basename(f) for f in glob.glob(src+"/*")))
