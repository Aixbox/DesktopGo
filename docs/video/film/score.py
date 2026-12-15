"""FOUR / TIDES. Original 40 bar score and synchronised foley, 48 kHz stereo."""
from pathlib import Path
import numpy as np
from scipy import signal
from scipy.io import wavfile
from key_audio import duck_music, keyboard_track

out=Path(__file__).resolve().parents[3]/'tmp'/'film-mix'
out.mkdir(exist_ok=True,parents=True)
sr=48000
rng=np.random.default_rng(713)
pi=np.pi
def time(sec):return np.arange(round(sr*sec))/sr
def bus():return np.zeros((sr*80,2),np.float32)
score,fx,sea=bus(),bus(),bus()
def put(buf,pos,v,pan=0):
    i=int(sr*pos); n=min(len(v),len(buf)-i)
    if n>0:buf[i:i+n]+=v[:n,None]*np.array([np.sqrt(1-pan),np.sqrt(1+pan)])
def filt(v,lo,hi):return signal.sosfilt(signal.butter(2,[lo,hi],btype='bandpass',output='sos',fs=sr),v)
def freq(m):return 440*2**((m-69)/12)
def noise(t,lo=300,hi=6000):return filt(rng.normal(size=len(t)),lo,hi)
def note(pos,m,g,tail=2.6,pan=0,soft=False,buf=score):
    t=time(tail);f=freq(m);w=t*f*2*pi
    a=g*(1-np.exp(-t*(65 if soft else 380)))*np.exp(-5*t/tail)*np.minimum(1,(tail-t)*25)
    snd=np.sin(w+.65*np.exp(-14*t)*np.sin(w*2.003))+.29*np.sin(w*2.002)*np.exp(-2.6*t)+.1*np.sin(w*3.011)*np.exp(-6*t)+.042*np.sin(w*5.08)*np.exp(-15*t)
    put(buf,pos,a*snd,pan)
    if not soft:put(buf,pos+.017,.24*a*np.sin(w*1.0015),-pan*.8)
def wash(pos,m,g,d):
    t=time(d);w=2*pi*freq(m)*t
    env=g*np.minimum(1,t/.72)*np.clip((d-t)/1.6,0,1)**1.4
    for s in [-1,1]:
        phase=w*(1+.0022*s)+.19*np.sin(3.2*t+s)+rng.uniform(0,6)
        v=np.sin(phase)+.34*np.sin(phase*2+.5)+.13*np.sin(phase*3+.2)+.07*np.sin(phase*4+2)
        put(score,pos,env*v,s*.87)
def bass(pos,m,g,d):
    t=time(d);w=2*pi*freq(m)*t
    v=np.sin(w)+.27*np.sin(2*w)+.12*np.sin(3*w)
    put(score,pos,g*np.minimum(1,t/.04)*np.exp(-1.5*t/d)*np.minimum(1,(d-t)/.12)*v)
def kick(pos,g):
    t=time(.48);p=2*pi*(47*t-3.8*np.exp(-42*t)-.4*np.exp(-290*t));put(score,pos,g*np.tanh(1.6*np.sin(p))*np.exp(-10*t)*np.minimum(1,800*t))
def snap(pos,g):
    t=time(.25)
    for dt in [0,.008,.017]:put(score,pos+dt,g*noise(t,840,6900)*np.exp(-(31 if dt else 130)*t),rng.uniform(-.35,.35))
    put(score,pos,g*.6*np.sin(2*pi*190*t)*np.exp(-24*t))
def hat(pos,g):
    t=time(.14);put(score,pos,g*noise(t,7300,14600)*np.exp(-53*t),rng.uniform(-.6,.6))

# A suspended D / G figure. The first complete major resolution lands at 48 seconds.
chords=[(38,57,62,64,69),(34,53,57,62,65),(31,50,57,58,65),(36,55,60,62,67),
        (38,53,57,60,64),(34,53,57,62,65),(36,55,58,62,65),(33,52,55,60,64),
        (31,50,57,58,65),(34,53,57,62,65),(38,53,57,60,64),(36,55,60,62,67),
        (41,57,60,64,67),(36,55,60,64,67),(34,53,57,60,65),(38,53,57,60,64),
        (36,55,60,62,67),(34,53,57,62,65),(31,50,55,57,62),(38,50,57,62,67)]
for bar,(root,*keys) in enumerate(chords):
    p=bar*4;power=.38 if p==0 else .68 if p in (4,28,32,44,56,72) else 1
    for i,m in enumerate(keys):wash(p+i*.027,m,.025*power,5.6)
    if p>=8:
        for f in [0,2]:
            if p+f in (56,58,70,72,78):continue
            bass(p+f,root,.135*power,1.91)
    if 8<=p<32 or 36<=p<44 or 48<=p<56 or 60<=p<72:
        for j,k in enumerate([0,2,3,1,2,0,3,2,0,1,2,3,2,1,2,3]):
            if j in (3,12) or (bar%2 and j%3==1): continue
            note(p+j*.25,keys[k]+12,.036*power*(1 if j%2 else 1.36),.69,(-1)**j*.58)
    if p in (8,12,24,36,48,52,60,64,68):
        for j,i in enumerate([0,1,2,3]):note(p+j*.037,keys[i],.047,3.05,j*.2-.35,True)
for i in range(40):
    p=2*i
    if 8<=p<30 or 36<=p<44 or 48<=p<56 or 60<=p<70:
        k=.72 if p in (14,16,18,20,38,40) else 1
        for beat in ([0,.75,1.5] if i%2 else [0,1]):kick(p+beat,.29*k)
        for beat in [.5,1.5]:snap(p+beat,.065*k)
        for j in range(8):hat(p+j*.25+.008*(j%2),(.048 if j%2 else .019)*k)
    if p in (4,30,34,44,70,74):kick(p,.21)
for p,melody in [(2,[62,69]),(10,[74,79,81]),(18,[72,69]),(24,[62,67,69,74]),(35.5,[62,67]),(40,[69,67,64]),(48.5,[77,81,84,86,81]),(54,[79,76,72]),(60,[74,77,81]),(65,[79,76,72]),(70,[74,69,67]),(74,[62,67])]:
    for j,m in enumerate(melody):note(p+[0,.75,1.5,2.5,3.25][j],m,.102 if p in (74,10,48.5) else .07,3.9,(-1)**j*.22)
for p,m in [(74,74),(74.75,79)]:note(p,m,.068,4.2)

def hit(p,g=.19,f=570,pan=0):
    t=time(.15);v=noise(t,1200,9100)*np.exp(-122*t)+.6*np.sin(f*t*2*pi)*np.exp(-53*t)+.27*np.sin(2.4*f*t*2*pi)*np.exp(-74*t)
    put(fx,p,g*v,pan);put(fx,p+.055,.38*g*noise(t,600,9200)*np.exp(-140*t),pan)
def sweep(p,d,g=.16,direction=1):
    t=time(d);f=t/d;v=noise(t,130,1650)*np.sin(pi*f)**2+noise(t,2500,9200)*np.sin(pi*f)**6*.15
    for s in [-1,1]:put(fx,p,g*v*(.5+s*(f-.5)*direction),s*.92)
for p in [1.2,13.93,18.33,23.98,26.58,29.2,30.76,35.97,38.72,43.6,55.61,56.34,60.99,63.36,65.96,68,73.51]:hit(p,.2,rng.uniform(330,730))
for p in [35.97,73.51]:
    for f in (245,490,1270):hit(p,.13,f)
    note(p,62,.097,.69,0,False,fx)
for p in [3.62,7.12,8.24,10.22,13.56,18.36,19.57,23.3,26.31,28.91,31.22,33.49,35,38.4,41.47,45.17,48.11,52.86,56.45,59.32,61.23,62.97,65.43,67.39,69.52,71.59,72.96]:sweep(p,1.38 if p in [7.12,31.22,69.52,71.59] else .85,.28 if p in [7.12,69.52,72.96] else .16,1 if int(p)%2 else -1)
for p,d,g in [(0,7,.15),(38,6,.12),(44,4.9,.075),(52,12,.21)]:
    t=time(d);env=np.sin(pi*t/d)**1.3*(.6+.38*np.sin(t*1.7+.3))
    for s in (-1,1):put(sea,p,g*env*(noise(t,90,530)+.29*noise(t,560,4300)),s*.94)

def room(x,decay,level):
    t=time(decay)
    for ch in range(2):
        h=noise(t,200,6000)*np.exp(-6*t/decay)*np.minimum(1,t*24);h*=level/np.linalg.norm(h)
        x[:,ch]+=signal.oaconvolve(x[:,ch],h.astype('f'))[:len(x)]
room(score,2.6,.22);room(fx,.77,.15)
wavfile.write(str(out/'music-bed.wav'),sr,score)
wavfile.write(str(out/'interface.wav'),sr,fx)
fx += keyboard_track(80)
duck_music(score,80)
for name,track in [('music',score),('foley',fx),('surf',sea)]:
    track[:sr//8]*=np.linspace(0,1,sr//8)[:,None];track[-sr*2:]*=np.clip(np.linspace(1.3,-.35,sr*2),0,1)[:,None]
    wavfile.write(str(out/(name+'.wav')),sr,track)
mix=score+fx+sea
wavfile.write(str(out/'mix.wav'),sr,np.tanh(mix*1.65).astype('f'))
print('Original stereo mix:',len(mix)/sr,'s, peak',abs(mix).max())
