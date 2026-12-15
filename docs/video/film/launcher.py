from studio import *

names={'photoshop':'Photoshop','lr':'Lightroom','premierepro':'Premiere Pro','aftereffects':'After Effects','retouch':'修图','cut':'剪辑','tides':'潮汐海报','figma':'Figma','vscode':'VS Code','blender':'Blender','notion':'Notion','file_folder':'素材库','slack':'Slack','chrome':'Chrome','headphone':'音乐','camera':'相机','gear':'设置','calendar':'日历','firefox':'Firefox','cloud':'云盘','books':'阅读','memo':'笔记','compass':'地图','framed_picture':'照片','stopwatch':'时钟','studio_microphone':'录音机','laptop':'此电脑'}
orig='figma photoshop premierepro notion blender file_folder vscode chrome lr aftereffects slack calendar headphone tides compass framed_picture books cloud memo camera stopwatch'.split()
grouped='figma retouch cut notion blender file_folder vscode chrome slack calendar headphone tides compass framed_picture books cloud memo camera stopwatch'.split()
final=['tides']+[k for k in grouped if k!='tides']
sets={'retouch':['photoshop','lr'],'cut':['premierepro','aftereffects']}
dock='chrome file_folder framed_picture headphone notion vscode gear'.split()
icons={'photoshop':('001d34','36b6ff','Ps'),'lr':('001d34','36b6ff','Lr'),'premierepro':('080937','adaaff','Pr'),'aftereffects':('080937','adaaff','Ae')}
def icon(k,x,y,z=90):
    with layer(x,y,z/100):
        if k=='tides':
            grad(-50,-50,100,100,'bca5ff','5c36bd',1,1,24,2);box(-49,-49,98,98,'e5ddff',.5,24,1.6)
            circle(-17,-17,8,'f6eaff');poly([(-35,24),(-12,-6),(1,9),(16,-18),(35,24)],'e8ddff');poly([(-12,24),(16,-18),(35,24)],white,.88)
        elif k in icons:
            bg,fg,lab=icons[k];box(-50,-50,100,100,bg,1,22);text(0,19,lab,56,fg,'e','c')
        elif k in sets:
            glass(-52,-52,104,104,24,'8685a5',.48)
            for i,p in enumerate(sets[k]):icon(p,-22+i*44,-20,36)
        elif k in ('vscode','figma','slack','blender','calendar','memo','studio_microphone','file_folder','camera','framed_picture','books','cloud','gear','headphone','compass','stopwatch'):
            bg={'figma':'202126','headphone':'c0b7f8','file_folder':'e3f2ff','framed_picture':'f3ecfb','cloud':'63aff5','gear':'d8dce3','memo':'ffebb8','calendar':'fffafa','camera':'c3d7f5'}.get(k,'fafaff')
            box(-50,-50,100,100,bg,1,23);s=72 if k in ('vscode','slack','figma') else 85;pic(k,-s/2,-s/2,s)
        else:pic(k,-50,-50,100,100,r=22 if k=='notion' else 0)
def taskbar():
    box(0,1014,1920,66,'121321',.94);ln(0,1014,1920,1014,white,.15)
    for j,k in enumerate(['windows11','file_folder','chrome','logo','notion','vscode','framed_picture']):
        x=960+(j-3)*63;pic(k,x-17,1030,34) if j in (0,3) else icon(k,x,1047,35)
    box(948,1072,24,4,lav,1,2);text(1878,1043,'17:42',17,white,'e','r');text(1878,1065,'2026/06/21',15,white,'en','r');text(1745,1054,'中',19,white,'r','r')
    for j in range(4):box(1764+j*5,1054-(j+1)*4,3,(j+1)*4,white,.94,1)
def spot(i):return 131+193*(i%7),193+177*(i//7)
def taskbar_control(x,y,k,active=False):
    with layer(x,y):
        glass(-25,-23,50,46,14,'7060ad' if active else '36354c',.7)
        if k=='bot':
            box(-11,-6,22,15,white,.97,4,2);ln(-5,-11,0,-11,white,1,2);ln(0,-11,0,-7,white,1,2)
            for d in (-1,1):ln(14*d,-1,14*d,4,white,1,2);ln(d*4,0,d*4,3,white,1,2)
        else:
            box(-11,-10,22,20,white,1,3,2);circle(4,-4,2);poly([(-10,6),(-3,-1),(3,5),(6,2),(10,6)],white,1,2,False)
def topbar(pre=0,query='',caret=False,active=False,open_tile=False):
    box(382,29,656,57,'0c1024',.52,31);box(382,29,656,57,white,.23,31,1.4)
    if pre<1:
        s=query or '搜索应用、快捷入口、文件和文件夹...';a=1-pre
        text(407,65,s,21,white,'r','l',a*(1 if query else .7));ln(928,45,928,70,white,.28*a);text(953,65,'全部',19,white,'r','l',a);poly([(1000,55),(1006,61),(1012,55)],white,a,2,False)
        if caret:ln(408+width(query,21),46,408+width(query,21),70,lav,1,2)
    if pre>0:
        with layer(a=pre):
            for j in range(4):box(405+j%2*11,48+j//2*11,8,8,white,1,2,1.5)
            text(440,65,'AI 布局预览',20,white,'b');text(688,65,'退出预览',19);text(800,65,'继续调整',19)
            box(906,36,124,43,'d2c8ff' if active else 'a692ff',1,24);text(968,65,'应用布局',19,ink,'b','c')
    taskbar_control(1291,57,'tile',open_tile);taskbar_control(1354,57,'bot')
def base(theme='folds',alpha=1,shade=.56):
    with layer(a=alpha):
        clip(0,0,1420,860,38);pic(theme,0,0,1420,860);box(0,0,1420,860,'11152c',shade);grad(0,0,1420,860,'757b9b','12132a',.21,.18,38,2)
        if theme=='stars':grad(0,0,1420,860,'542856','7a5071',.23,.15,38,2)
    box(.5,.5,1419,859,white,.32*alpha,38,1.6)
def lower():
    for j in range(3):circle(690+j*20,678,4.2,white,1 if not j else .3)
    glass(345,720,730,110,32,'bcb9e1',.18)
    for j,k in enumerate(dock):icon(k,710+(j-3)*98,775,70)
def cell(key,x,y,z=1,angle=0,label=1,a=1,sy=1):
    if a<.01:return
    with layer(x,y,z,angle,a,sy):
        icon(key,0,0,90)
        if label>.01:
            text(0,80,names[key],19,'030318','r','c',.6*label);text(0,79,names[key],19,white,'r','c',label)
def still(state=final,labels=1,alpha=1):
    for i,k in enumerate(state):cell(k,*spot(i),label=labels,a=alpha)
def window(state=final,theme='folds',pre=0,active=False,open_tile=False):
    shadow(0,20,1420,860,42,36,.52);base(theme);topbar(pre,active=active,open_tile=open_tile);still(state);lower()
def groups(t):
    # Icons glide into their parent folders. Other cells close ranks in reading order.
    for i,k in enumerate(grouped):
        if k in sets:continue
        x,y=spot(orig.index(k));xx,yy=spot(i);p=ez(t,19.74+i*.018,20.76+i*.018)
        cell(k,mix(x,xx,p),mix(y,yy,p)-22*sin(p*pi),1-.1*sin(p*pi))
    for j,k in enumerate(sets):
        xx,yy=spot(j+1);st=19.28+j*.31;p=sp(t,st+.45,st+1.3)
        cell(k,xx,yy,.73+.27*p,a=sm(t,st+.38,st+.72))
        for q,v in enumerate(sets[k]):
            x,y=spot(orig.index(v));f=ez(t,st,st+.83)
            cell(v,mix(x,xx-20+q*40,f),mix(y,yy-18,f)-48*sin(pi*f),1-.64*f,label=1-f,a=1-sm(f,.77,1))
def folder(t):
    p=fast(t,26.58,27.23)*(1-ez(t,29.2,29.88));cx,cy=spot(1)
    if p<=0:return
    box(-500,-500,2420,1860,'090b1b',.69*p)
    with layer(mix(cx,710,p),mix(cy,424,p),.14+.86*p,a=sm(p,0,.3)):
        shadow(-271,-170,542,363,43,26);glass(-271,-183,542,363,43,'38374e',.99)
        text(0,-104,'修图',33,white,'b','c');ln(-210,-71,210,-71,white,.11)
        for idx,k in enumerate(sets['retouch']):cell(k,(idx-.5)*207,16+11*(1-p),1.16)
def drag(t):
    start=spot(11);pick=sm(t,30.75,31.19);drop=sp(t,35.98,36.78);lift=pick*(1-drop)
    x,y=curve(t,[(31,*start),(31.96,831,409),(33.3,563,299),(34.85,207,175),(35.6,126,182),(35.98,131,193)])
    if t>35.98:y+=9*exp(-7*(t-35.98))*sin((t-35.98)*18)
    ix=11-sum(u(t,t0,t0+.32) for t0 in [31.59,32.18,32.53,32.82,33,33.1,33.22,33.35,33.47,33.74,34.2])
    for i,k in enumerate(grouped):
        if k=='tides':continue
        x0,y0=spot(i);x1,y1=spot(final.index(k));p=sp(11-ix,10-i,11-i) if i<11 else 0
        if i==6:p=sm(t,32.74,33.54)
        cell(k,mix(x0,x1,p),mix(y0,y1,p),1-.09*sin(pi*p))
    if lift>0:
        a=sm(t,34.24,34.62)*lift;box(74,136,114,114,lav,.19*a,29);box(74,136,114,114,lav,.6*a,29,2)
        shadow(x-52,y-26,104,106,26,15,.55*lift);glow(x,y,144,'a391ff',.37*lift)
    cell('tides',x,y,1+.22*lift,(-6-6*sin(4*t))*lift,1-pick+sm(t,36.1,36.48),sy=1+lift*.035)
    return x,y
