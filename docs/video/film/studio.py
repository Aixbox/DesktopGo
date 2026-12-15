"""Drawing desk for the DesktopGo film. All positions are in 1920 x 1080 space."""
from pathlib import Path
from math import pi,sin,cos,exp,sqrt
from functools import lru_cache
from contextlib import contextmanager
import numpy as np
import moderngl, skia as sk, resvg_py
from PIL import Image,ImageFilter

HERE=Path(__file__).resolve().parent
ROOT=HERE.parents[2]
ASSET=HERE/'assets'
MIX=ROOT/'tmp/film-mix'
DEST=ROOT/'output/video'
DEST.mkdir(exist_ok=True,parents=True)
W,H=1920,1080
white='ffffff';lav='c8baff';ink='131425';dark='090a15'
gpu=moderngl.create_standalone_context()
ctx=sk.GrDirectContext.MakeGL();ctx.setResourceCacheLimit(1400*1024**2)
sw=sk.SamplingOptions(sk.FilterMode.kLinear,sk.MipmapMode.kLinear)
rect=sk.Rect.MakeXYWH
def init(w,h):
    global surface,c,spec
    spec=sk.ImageInfo.Make(w,h,sk.kBGRA_8888_ColorType,sk.kPremul_AlphaType)
    surface=sk.Surface.MakeRenderTarget(ctx,sk.Budgeted.kNo,spec)
    c=surface.getCanvas()
    c.scale(w/W,h/H)
def output(data):
    assert surface.readPixels(spec,data,data.strides[0])
def sat(x):return min(1,max(0,x))
def u(t,a,b):return sat((t-a)/(b-a))
def sm(t,a,b):
    v=u(t,a,b);return v*v*(3-2*v)
def ez(t,a,b):
    v=u(t,a,b);return v**3*(v*(v*6-15)+10)
def fast(t,a,b):return 1-(1-u(t,a,b))**4
def sp(t,a,b):
    v=u(t,a,b);return 1-exp(-7*v)*cos(10*v) if v<1 else 1
def mix(x,y,p):return x+(y-x)*p
def curve(t,points):
    r=points[0][1:]
    for p,q in zip(points,points[1:]):
        r=tuple(mix(v,w,sm(t,p[0],q[0])) for v,w in zip(r,q[1:]))
    return r
def gate(t,a,b,d=.45):return sm(t,a,a+d)*sm(t,b,b-d)
def col(x,a=1):return (round(255*sat(a))<<24)+int(x,16)
def paint(cl=white,a=1,s=0):
    p=sk.Paint(AntiAlias=True,Color=col(cl,a))
    if s:p.setStyle(sk.Paint.kStroke_Style);p.setStrokeWidth(s);p.setStrokeCap(sk.Paint.kRound_Cap);p.setStrokeJoin(sk.Paint.kRound_Join)
    return p
def box(x,y,w,h,cl=white,a=1,r=0,s=0):
    if a>.001:c.drawRoundRect(rect(x,y,w,h),r,r,paint(cl,a,s))
def circle(x,y,r,cl=white,a=1,s=0):c.drawCircle(x,y,r,paint(cl,a,s))
def ln(x,y,x2,y2,cl=white,a=1,s=1):c.drawLine(x,y,x2,y2,paint(cl,a,s))
def poly(pts,cl=white,a=1,s=0,close=True):
    path=sk.Path();path.moveTo(*pts[0]);[path.lineTo(*pt) for pt in pts[1:]]
    if close:path.close()
    c.drawPath(path,paint(cl,a,s))
def grad(x,y,w,h,start,end,a=1,b=1,r=0,axis=0):
    p=paint();p.setShader(sk.GradientShader.MakeLinear([(x,y),(x+w*(axis!=0),y+h*(axis!=1))],[col(start,a),col(end,b)]));c.drawRoundRect(rect(x,y,w,h),r,r,p)
def glow(x,y,r,cl=lav,a=.35):
    if a<=0:return
    p=paint();p.setShader(sk.GradientShader.MakeRadial((x,y),r,[col(cl,a),col(cl,a*.3),col(cl,0)],[0,.42,1]));c.drawCircle(x,y,r,p)
def shadow(x,y,w,h,r=18,sigma=25,a=.36,cl='030316'):
    p=paint(cl,a);p.setMaskFilter(sk.MaskFilter.MakeBlur(sk.kNormal_BlurStyle,sigma,False));c.drawRoundRect(rect(x,y,w,h),r,r,p)
def clip(x,y,w,h,r=0):c.clipRRect(sk.RRect.MakeRectXY(rect(x,y,w,h),r,r),doAntiAlias=True)
@contextmanager
def layer(x=0,y=0,z=1,angle=0,a=1,zy=1):
    if a<.999:c.saveLayerAlpha(None,round(sat(a)*255))
    else:c.save()
    c.translate(x,y);c.rotate(angle);c.scale(z,z*zy)
    try:yield
    finally:c.restore()
@contextmanager
def zoom(cx,cy,z,x=960,y=540,tilt=0,rot=0):
    with layer(x,y,z,rot):
        if tilt:
            m=sk.Matrix();m.setAll(1,0,0,0,1,0,tilt*.00028,tilt*-.0001,1);c.concat(m)
        c.translate(-cx,-cy);yield

faces={'r':'msyh.ttc','b':'msyhbd.ttc','l':'msyhl.ttc','s':'simsun.ttc','en':'segoeui.ttf','e':'seguisb.ttf','eb':'segoeuib.ttf','ser':'times.ttf','it':'georgiai.ttf','mono':'consola.ttf'}
tf={key:sk.Typeface.MakeFromFile('C:/Windows/Fonts/'+file) for key,file in faces.items()}
@lru_cache(800)
def font(z,f):
    obj=sk.Font(tf[f],z);obj.setSubpixel(True);obj.setHinting(sk.FontHinting.kNone);obj.setEdging(sk.Font.Edging.kAntiAlias);return obj
def width(text,z,f='r'):return font(z,f).measureText(text)
def text(x,y,txt,z=30,cl=white,f='r',al='l',a=1,track=0):
    if a<.002 or not txt:return
    ft=font(z,f);p=paint(cl,a);w=ft.measureText(txt)+track*(len(txt)-1);x-=w*(.5 if al=='c' else 1 if al=='r' else 0)
    if not track:c.drawSimpleText(txt,x,y,ft,p)
    else:
        for ch in txt:c.drawSimpleText(ch,x,y,ft,p);x+=ft.measureText(ch)+track
def reveal(t,at,end,x,y,txt,size=58,face='b',cl=white,align='c',speed=.047):
    w=width(txt,size,face);x-=w/2 if align=='c' else 0
    for j,ch in enumerate(txt):
        p=fast(t,at+j*speed,at+j*speed+.65);q=sm(t,end-.43,end)
        text(x,y+26*(1-p)-10*q,ch,size,cl,face,'l',p*(1-q));x+=width(ch,size,face)
@lru_cache(None)
def image(name):
    src={'logo':ROOT/'public/logo.svg','coast':ROOT/'public/wallpapers/Ocean-Highway.jpg','stars':ROOT/'public/wallpapers/starry-sky.png'}.get(name,ASSET/(name+'.png'))
    if not src.exists():src=next((ASSET/'icons').glob(name+'.*'))
    if src.suffix=='.svg':
        data=resvg_py.svg_to_bytes(svg_path=str(src),width=1400 if name=='logo' else 512,skip_system_fonts=True)
    else:data=src.read_bytes()
    im=sk.Image.MakeFromEncoded(data)
    return im.makeTextureImage(ctx,sk.GrMipmapped.kYes)
def pic(name,x,y,w,h=None,a=1,r=0):
    if a<=0:return
    im=image(name);h=h or w;srcw,srch=im.width(),im.height();z=max(w/srcw,h/srch)
    if r:c.save();clip(x,y,w,h,r)
    c.drawImageRect(im,rect((srcw-w/z)/2,(srch-h/z)/2,w/z,h/z),rect(x,y,w,h),sw,paint(white,a),sk.Canvas.kFast_SrcRectConstraint)
    if r:c.restore()
def cursor(x,y,t=0,click=-5,scale=1,alpha=1):
    if alpha<.01:return
    pr=u(t,click,click+.5)
    with layer(x,y,scale*(1-.19*sin(pi*min(1,2.6*pr))),a=alpha):
        if 0<pr<1:circle(0,0,7+44*fast(pr,0,1),lav,.95*(1-pr),2.5)
        pts=[(0,0),(1,35),(10,27),(17,42),(24,39),(17,24),(30,24)]
        poly([(x+1,y+2) for x,y in pts],dark,.37,4);poly(pts,'141521');poly(pts,white,1,2.2)
def glass(x,y,w,h,r=25,cl='272840',a=.94):
    box(x,y,w,h,cl,a,r);grad(x,y,w,h,white,white,.066,0,r,2);box(x,y,w,h,white,.19,r,1.3)
