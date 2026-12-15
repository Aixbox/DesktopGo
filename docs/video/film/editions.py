"""Recompose the short editions, make stem edits on beat boundaries, and typeset the key art."""
from scipy.io import wavfile
from render import ff,enc,sub
import studio as s
from scenes import *
from timing import master_time
from key_audio import duck_music, keyboard_track

def mix_trailer(length):
    sr,music=wavfile.read(MIX/'music-bed.wav');_,foley=wavfile.read(MIX/'interface.wav');_,surf=wavfile.read(MIX/'surf.wav');a=np.zeros((length*sr,2),'f')
    def take(buf,at,start,d,fade=.015,vol=1):
        i,j,n=round(at*sr),round(start*sr),round(d*sr);n=min(n,len(a)-i);ramp=min(round(fade*sr),n//2);v=buf[j:j+n].copy();v[:ramp]*=np.linspace(0,1,ramp)[:,None];v[-ramp:]*=np.linspace(1,0,ramp)[:,None];a[i:i+n]+=vol*v
    if length==30:
        cues=[(0,6,4),(4,16,8),(12,36,4),(16,48,6),(22,70,8)]
        hits=[(3.96,13.93),(6.86,18.33),(9.6,23.98),(11.3,30.76),(14.07,35.97),(25.5,73.51)]
        takes=[(.99,7.12,1.17),(6.61,18.36,.91),(11.53,31.22,1.42),(13.48,35,.89),(19.3,52.86,.87),(21.51,69.52,1.46),(23.62,71.59,.92),(25.01,72.96,.95)]
        take(surf,17,53,5,.56)
    else:
        cues=[(0,6,4),(4,48,4),(8,71,7)]
        hits=[(3.77,30.76),(6.89,35.97),(10.51,73.51)]
        takes=[(1,7.12,1.35),(3.87,31.2,1.5),(6.27,35,.75),(7.27,69.52,1.35),(8.79,71.59,.81),(10,72.96,.88)]
    for at,start,d in cues:take(music,at,start,d,.027)
    duck_music(a,length)
    a += keyboard_track(length)
    for at,start in hits:take(foley,at-.032,start-.032,.29,.021)
    for at,start,d in takes:take(foley,at,start,d,.087,.8)
    a[-sr:]*=np.linspace(1,0,sr)[:,None];file=MIX/f'{length}.wav';wavfile.write(str(file),sr,np.tanh(a*1.65).astype('f'));return str(file)

def thirty(t):
    if t<1.6:opening(master_time('opening',t))
    elif t<4:opening_product(8.34+(t-1.6)*2.13)
    elif t<7:ai_scene(master_time('ai',t))
    elif t<11:arrange(19+(t-7)*1.7)
    elif t<14.27:arrange(30.2+(t-11)*1.87)
    elif t<15:
        p=fast(t,14.27,14.6)
        if p<1:arrange(36.32)
        with layer(mix(580,960,p),mix(413,540,p),.12+.88*p,a=sm(p,0,.34)):
            with layer(-960,-540):editor(t)
    elif t<19.8:search_scene(master_time('search',t),short=True)
    elif t<22:
        with zoom(1364,496,1.08-.08*sm(t,19.8,22),1364,496):poster(t,True,0,sm(t,19.8,20.43))
    else:finish(48+t)
    caption(t,14.3,17.25,'那张落日照，存哪儿了？')

def vertical(t):
    # Dedicated 9:16 camera and type, preserving the drag hotspot across the move.
    box(0,0,1080,1920,'0a0a19');glow(540,870,860,'6453a9',.29)
    if t<1.82:
        p=ez(t,.59,1.76);x=mix(396,1572,p)
        pic('keys',540-x,305,1920,1080);grad(0,305,1080,315,'0a0a19','0a0a19',1,0);grad(0,1060,1080,326,'0a0a19','0a0a19',0,1)
        reveal(t,0,1.94,540,408,'你的 Windows 启动台',66,'b',speed=.021)
        text(540,1413,'Ctrl  +  空格',85,white,'b','c',fast(t,.28,.72));glow(540,970,670,'9974ff',.42*gate(t,1.33,1.82,.17))
    elif t<3.5:
        v=fast(t,1.82,2.82)
        pic('folds',0,0,1080,1920,.48);grad(0,0,1080,1100,'0b091c','0b091c',1,0)
        pic('logo',446,236,188,a=v);text(540,568,'DesktopGo',106,white,'eb','c',v)
        with zoom(710,430,.7+.65*(1-v),540,1077,.89*(1-v),-10*(1-v)):window(grouped)
        box(0,0,1080,1920,'c7b8ff',.76*(1-v))
    elif t<7.55:
        tt=30.25+1.69*(t-3.5)
        x,y=curve(tt,[(31,903,370),(31.96,831,409),(33.3,563,299),(34.85,207,175),(35.6,126,182),(35.98,131,193)])
        z=2.35+.35*sin(t*1.58);p=sm(tt,34.72,36.72)
        with zoom(mix(x,227.5,p),mix(y,281.5,p),mix(z,2.04,p),540,948):
            base();lower();topbar();a,b=drag(tt);cursor(a,b,tt,30.76 if tt<34 else 35.97,.86,1-sm(tt,35.98,36.64))
        grad(0,0,1080,605,'0a0918','0a0918',1,0);grad(0,1235,1080,685,'0a0918','0a0918',0,1)
        box(0,0,1080,1920,'0a0918',p*.94)
        if p>0:
            with zoom(227.5,281.5,2.04,540,948):
                for i in [0,1,7,8]:
                    with layer(a=p):icon(final[i],*spot(i),90)
        reveal(t,3.5,7.29,540,316,'最常用的，',75);reveal(t,4.07,7.41,540,427,'放在最顺手的地方。',72)
    elif t<10.65:
        p=ez(t,7.55,10.56);q=sm(t,10.24,10.65)
        with layer(540,948-193*p,.83+(1.69-.83)*p,a=1-q):
            with layer(-960,-540):logo_stage(71.86+(t-7.55)*.662)
        pic('logo',415,630,250,a=q)
    else:
        pic('logo',415,630,250);text(540,1033,'DesktopGo',114,white,'eb','c',fast(t,10.65,11.29))
        reveal(t,10.96,16,540,1177,'重新想象你的桌面。',61,'r')
        text(540,1467,'github.com/Aixbox/DesktopGo',39,lav,'e','c',sm(t,11.49,12.07))

def cover():
    s.init(3840,2160);pic('folds',0,0,W,H);grad(0,0,W,H,'070817','08091b',.71,.16,axis=1)
    with zoom(710,430,.75,1322,534,.38,-6):window(final)
    pic('logo',98,263,145);text(95,561,'DesktopGo',121,white,'eb');text(103,697,'重新想象你的桌面。',68,white,'b')
    text(108,808,'Windows 10 / 11',32,'cdc4ff','e');ln(408,782,408,813,lav,.55,2);text(434,808,'开源启动台',31,'cdc4ff','r')
    data=np.empty((2160,3840,4),'uint8');s.output(data)
    Image.fromarray(data[:,:,[2,1,0]]).save(DEST/'DesktopGo-Cover.jpg',quality=96,subsampling=0)

def edition(length):
    short=length==15;w,h=(1080,1920) if short else (1920,1080);s.init(w,h)
    if short:s.c.scale(1920/w,1080/h)
    buf=np.empty((h,w,4),'uint8');file=DEST/('DesktopGo-Vertical-15s.mp4' if short else 'DesktopGo-Cut-30s.mp4')
    cmd=ff+['-f','rawvideo','-video_size',f'{w}x{h}','-pixel_format','bgra','-framerate','30','-i','pipe:0','-i',mix_trailer(length),'-vf','scale=out_color_matrix=bt709:out_range=tv']+enc+['-c:a','aac','-b:a','320k','-af','alimiter=limit=0.84:level=0:latency=1','-movflags','+faststart',str(file)]
    with sub.Popen(cmd,stdin=sub.PIPE) as proc:
        try:
            for i in range(length*30):
                if short:vertical(i/30)
                else:thirty(i/30)
                assert s.c.getSaveCount()==1;s.output(buf);proc.stdin.write(buf)
        finally:proc.stdin.close()
        if proc.wait():raise RuntimeError('Encoding failed')
    print(file,flush=True)
if __name__=='__main__':
    cover();edition(30);edition(15)
